// Model catalogs, reasoning scales and the data every composer model control
// reads. Pure data and functions: the composer's ModelSwitcher and
// ReasoningRail draw them, Settings and the remote host read the same lists.

import type { ClaudeModel } from "../../lib/claude";
import type { CursorModel } from "../../lib/cursor";
import type { LMStudioModel } from "../../lib/lmStudio";
import { OPENAI_CUSTOM_NAME, openAiCustomModelDetail, openAiCustomModelError, type OpenAiCustomModel } from "../../lib/openaiCustom";
import { filterOpenRouterModels, looksLikeModelSlug, openRouterVendor, type OpenRouterModel } from "../../lib/openRouterCatalog";
import { visibleClaudeModels } from "../../lib/claude";
import { sortByFavorites } from "../../lib/modelFavorites";

export type ModelKind = "sol" | "terra" | "luna" | "astra" | "generic";
/** "default" sends no effort, so the model decides. Only Experiential Labs offers it. */
export type ReasoningEffort = "default" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

export interface RuntimeModel {
  id: string;
  model: string;
  displayName: string;
  description: string;
  supportedReasoningEfforts: Array<{ reasoningEffort: string; description: string }>;
  defaultReasoningEffort: string;
  isDefault: boolean;
}

/**
 * The named OpenAI tiers Mythra Code has copy for. The menu is driven by the
 * account's live `model/list` response; this only supplies a tagline when a
 * runtime model matches one of them, and stands in as the whole list when the
 * runtime reports nothing at all.
 */
export const OPENAI_MODELS: Array<{ kind: ModelKind; name: string; id: string; tagline: string }> = [
  { kind: "sol", name: "GPT-5.6 Sol", id: "gpt-5.6-sol", tagline: "Detail and polish" },
  { kind: "terra", name: "GPT-5.6 Terra", id: "gpt-5.6-terra", tagline: "Everyday power" },
  { kind: "luna", name: "GPT-5.6 Luna", id: "gpt-5.6-luna", tagline: "Fast and focused" },
  { kind: "astra", name: "GPT-6 Astra", id: "gpt-6-astra", tagline: "Frontier intelligence" },
];

function namedModel(id: string) {
  const known = OPENAI_MODELS.find((entry) => entry.id === id);
  if (known) return known;
  // Runtime model IDs carry the family after a numeric GPT version. Match
  // complete IDs, including future variants, without borrowing copy for
  // unrelated names that happen to contain a family name.
  const family = /^gpt-\d+(?:\.\d+)*-(sol|terra|luna)(?:-[a-z0-9]+)*$/.exec(id)?.[1];
  return family ? OPENAI_MODELS.find((entry) => entry.kind === family) : undefined;
}

export function modelKind(model: string): ModelKind {
  return namedModel(model)?.kind ?? "generic";
}

export interface OpenAiModelOption {
  id: string;
  name: string;
  tagline: string;
  kind: ModelKind;
  isDefault: boolean;
}

/** Every model the account can actually run, described where Mythra Code knows one. */
export function openAiModelOptions(runtimeModels: RuntimeModel[]): OpenAiModelOption[] {
  if (!runtimeModels.length) {
    return OPENAI_MODELS.map((entry) => ({ ...entry, isDefault: entry.kind === "sol" }));
  }
  const options: OpenAiModelOption[] = [];
  const seen = new Set<string>();
  for (const entry of runtimeModels) {
    const id = (entry.model || entry.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const known = namedModel(id);
    options.push({
      id,
      name: entry.displayName?.trim() || known?.name || id,
      tagline: entry.description?.trim() || known?.tagline || id,
      kind: known?.kind ?? modelKind(id),
      isDefault: Boolean(entry.isDefault),
    });
  }
  return options;
}

/**
 * Offered only when the CLI's own catalog cannot be read. Claude Code has no
 * `models` subcommand; the live catalog comes from the stream-json
 * `list_models` control request. An older CLI, a signed-out install, or a
 * launch failure leaves this list, which the menu labels as a built-in list.
 */
export const CLAUDE_MODELS = [
  { id: "claude-fable-5", name: "Fable 5", tagline: "Frontier coding" },
  { id: "claude-opus-5", name: "Opus 5", tagline: "Deepest reasoning" },
  { id: "claude-sonnet-5", name: "Sonnet 5", tagline: "Balanced power" },
  { id: "claude-haiku-4-5", name: "Haiku 4.5", tagline: "Fast and efficient" },
];

export const CLAUDE_FALLBACK_MODELS: ClaudeModel[] = CLAUDE_MODELS.map((entry) => ({
  id: entry.id,
  displayName: entry.name,
  description: entry.tagline,
  resolvedModel: entry.id,
  disabled: false,
  supportedEfforts: [],
}));

// ---------------------------------------------------------------- reasoning

export interface EffortStop { value: ReasoningEffort; label: string }

/** One vocabulary for every provider (06 B.4 #48). */
const FIVE_LEVELS: EffortStop[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Max" },
];
// Nothing is known about Experiential Labs models, so the first stop sends no effort.
const WITH_DEFAULT: EffortStop[] = [{ value: "default", label: "Default" }, ...FIVE_LEVELS];

/** The stops the reasoning rail offers for a provider (and, for LM Studio, its model). */
export function effortStops(provider: string, lmStudioModel?: LMStudioModel): EffortStop[] {
  if (provider === "openai_custom") return WITH_DEFAULT;
  if (provider === "lmstudio" && lmStudioModel?.reasoningEfforts.length) {
    return FIVE_LEVELS.filter((entry) => lmStudioModel.reasoningEfforts.includes(entry.value as LMStudioModel["reasoningEfforts"][number]));
  }
  return FIVE_LEVELS;
}

/** "ultra" is a legacy alias of Max. */
export function effortIndexIn(stops: EffortStop[], effort: ReasoningEffort): number {
  const normalized = effort === "ultra" ? "max" : effort;
  return Math.max(0, stops.findIndex((entry) => entry.value === normalized));
}

// ---------------------------------------------------------------- switcher catalogs

/** One row in the model switcher's right pane. */
export interface SwitcherModel {
  id: string;
  name: string;
  /** Tagline on the same line, right-aligned and truncated. */
  detail?: string;
  /** Short trailing fact ("Update required", "128K ctx"). */
  meta?: string;
  /** Listed but not selectable (plan or policy). */
  disabled?: boolean;
  /** Row tooltip. */
  title?: string;
  /** Rows that can't be starred (unavailable models). */
  noFavorite?: boolean;
}

/** Everything the switcher's right pane needs for one provider. */
export interface SwitcherCatalog {
  /** "From your account", "Built-in list", … shown after the heading. */
  source: string;
  models: SwitcherModel[];
  /** The selected model's id (may be absent from `models`, then it is added). */
  selectedId: string;
  loading?: boolean;
  /** One quiet warning line above the list. */
  warning?: string;
  onRefresh?: () => void;
  favorites?: string[];
  onToggleFavorite?: (id: string) => void;
  /** "auto": a filter field when there are more than six models (G8). */
  search?: "auto" | "always";
  searchPlaceholder?: string;
  /** Custom ranking for a query; default is a substring match. */
  rank?: (models: SwitcherModel[], query: string) => SwitcherModel[];
  /** An id typed in the filter that can be used directly. */
  custom?: (query: string) => { id: string; label: string } | null;
  /** Idle browsing renders at most this many rows (search is never capped). */
  browseLimit?: number;
  /** Called (debounced) with the filter text, e.g. a remote slug lookup. */
  onQuery?: (query: string) => void;
  searching?: boolean;
  emptyText?: string;
  /** Intercepts a pick. Return true when it was handled (blocked or redirected). */
  intercept?: (model: SwitcherModel) => boolean;
  /** Runs after a pick in this catalog (LM Studio fits the effort to the new model). */
  afterPick?: (id: string) => void;
}

export function rankByFavorites(models: SwitcherModel[], favorites: string[] = []): SwitcherModel[] {
  return sortByFavorites(models, favorites, (entry) => entry.id);
}

export function defaultRank(models: SwitcherModel[], query: string): SwitcherModel[] {
  const q = query.trim().toLowerCase();
  if (!q) return models;
  return models.filter((entry) => `${entry.name} ${entry.id} ${entry.detail ?? ""}`.toLowerCase().includes(q));
}

export function openAiCatalog(runtimeModels: RuntimeModel[], model: string, extra: Partial<SwitcherCatalog> = {}): SwitcherCatalog & { selectedName: string } {
  const options = openAiModelOptions(runtimeModels);
  const selected = options.find((entry) => entry.id === model);
  return {
    source: runtimeModels.length ? "From your account" : "Built-in list",
    models: options.map((entry) => ({ id: entry.id, name: entry.name, detail: entry.tagline !== entry.id ? entry.tagline : undefined, title: `${entry.name} · ${entry.id}` })),
    selectedId: model || options[0]?.id || "",
    selectedName: selected?.name ?? (model || "Choose a model"),
    ...extra,
  };
}

/** The Claude trigger reads the catalog's own name, or the family for a raw saved id. */
export function claudeModelName(model: string, catalog: ClaudeModel[]): string {
  const match = catalog.find((entry) => entry.id === model);
  if (match) return match.displayName;
  const family = model.match(/^(?:claude(?:[-_ .]\d+)*[-_ ])?(fable|opus|sonnet|haiku)(?![a-z])/i)?.[1];
  return family ? `Claude ${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()}` : model || "Choose a model";
}

export function claudeCatalog(models: ClaudeModel[], model: string, options: {
  signedIn?: boolean;
  onUnavailableModel?: (model: ClaudeModel) => void;
} & Partial<SwitcherCatalog> = {}): SwitcherCatalog & { selectedName: string } {
  const { signedIn, onUnavailableModel, ...extra } = options;
  const live = models.length > 0;
  const source = live ? models : CLAUDE_FALLBACK_MODELS;
  const visible = visibleClaudeModels(source);
  const lookup = [...visible, ...source];
  return {
    source: live ? signedIn === false ? "Sign in for your plan's models" : "From Claude Code" : "Built-in list",
    models: visible.map((entry) => {
      const updateRequired = entry.unavailableReason === "update-required";
      return {
        id: entry.id,
        name: entry.displayName,
        detail: entry.description || undefined,
        meta: updateRequired ? "Update required" : entry.disabled ? "Not on your plan" : undefined,
        // An update-required row stays choosable: choosing it explains the update.
        disabled: entry.disabled && !updateRequired,
        noFavorite: entry.disabled,
        title: updateRequired ? `Update Claude Code${entry.requiredVersion ? ` to ${entry.requiredVersion} or newer` : ""}`
          : entry.disabled ? "Your Claude plan can't run this model" : `${entry.displayName} · ${entry.resolvedModel}`,
      };
    }),
    selectedId: model || visible[0]?.id || "",
    selectedName: claudeModelName(model, lookup),
    warning: signedIn !== false && (extra.warning || !live)
      ? `${extra.warning || "Couldn't read the Claude Code model catalog"} · ${live ? "Showing the last list" : "Showing the built-in list, which may not match your plan"}`
      : undefined,
    intercept: (row) => {
      const entry = source.find((candidate) => candidate.id === row.id);
      if (entry?.disabled) { onUnavailableModel?.(entry); return true; }
      return false;
    },
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== "warning")),
  };
}

function cursorFamily(model: CursorModel): string {
  const value = `${model.name} ${model.id}`.toLowerCase();
  if (value.includes("grok")) return "xAI";
  if (value.includes("claude")) return "Anthropic";
  if (value.includes("gemini")) return "Google";
  if (value.includes("gpt") || value.includes("openai")) return "OpenAI";
  if (value.includes("composer")) return "Cursor";
  if (model.id.toLowerCase() === "auto") return "Recommended";
  return "Cursor catalog";
}

function cursorScore(model: SwitcherModel, family: string, query: string): number {
  const name = model.name.toLowerCase();
  const id = model.id.toLowerCase();
  if (!query) {
    if (/grok.?4\.5/.test(`${name} ${id}`)) return 1000;
    if (id === "auto") return 900;
    return 0;
  }
  const lowerFamily = family.toLowerCase();
  const tokens = query.split(/\s+/).filter(Boolean);
  if (!tokens.every((token) => name.includes(token) || id.includes(token) || lowerFamily.includes(token))) return -1;
  let score = 0;
  if (name === query || id === query) score += 1000;
  if (name.startsWith(query)) score += 400;
  if (id.startsWith(query)) score += 300;
  if (name.includes(query)) score += 200;
  return score + tokens.reduce((total, token) => total + (name.startsWith(token) ? 30 : 0) + (id.startsWith(token) ? 20 : 0), 0);
}

export function cursorCatalog(models: CursorModel[], model: string, extra: Partial<SwitcherCatalog> = {}): SwitcherCatalog & { selectedName: string } {
  const catalog = models.length ? models : [{ id: "auto", name: "Auto", configOptions: [] }];
  const families = new Map(catalog.map((entry) => [entry.id, cursorFamily(entry)]));
  const selected = catalog.find((entry) => entry.id === model);
  return {
    source: models.length ? "From your subscription" : "Auto only · catalog unavailable",
    models: catalog.map((entry) => ({ id: entry.id, name: entry.name, detail: families.get(entry.id), title: `${entry.name} · ${entry.id}` })),
    selectedId: model || "auto",
    selectedName: selected?.name ?? (model || "Auto"),
    search: "always",
    searchPlaceholder: "Search by model, company or ID…",
    rank: (rows, query) => {
      const q = query.trim().toLowerCase();
      return rows
        .map((row) => ({ row, score: cursorScore(row, families.get(row.id) ?? "", q) }))
        .filter(({ score }) => score >= 0)
        .sort((left, right) => right.score - left.score || left.row.name.localeCompare(right.row.name))
        .map(({ row }) => row);
    },
    emptyText: "Try a company name like xAI, OpenAI, Anthropic or Google.",
    ...extra,
  };
}

function compactContext(value?: number): string {
  if (!value) return "";
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M ctx`;
  return `${Math.round(value / 1000)}K ctx`;
}

export function openRouterCatalog(models: OpenRouterModel[], model: string, extra: Partial<SwitcherCatalog> = {}): SwitcherCatalog & { selectedName: string } {
  const selected = models.find((entry) => entry.id === model);
  const byId = new Map(models.map((entry) => [entry.id, entry]));
  return {
    source: `${models.length || "Live"} tool-capable models`,
    models: models.map((entry) => ({
      id: entry.id,
      name: entry.name || entry.id,
      detail: openRouterVendor(entry.id).name,
      meta: [compactContext(entry.context_length), entry.supported_parameters?.includes("reasoning") ? "reasoning" : ""].filter(Boolean).join(" · ") || undefined,
      title: entry.id,
    })),
    selectedId: model,
    selectedName: selected?.name || model || "Choose a model",
    search: "always",
    searchPlaceholder: "Search models or enter provider/model…",
    browseLimit: 60,
    rank: (rows, query) => {
      if (!query.trim()) return rows;
      const ids = new Set(filterOpenRouterModels(rows.map((row) => byId.get(row.id) ?? { id: row.id, name: row.name }), query.trim()).map((entry) => entry.id));
      return rows.filter((row) => ids.has(row.id));
    },
    custom: (query) => {
      const slug = query.trim();
      return looksLikeModelSlug(slug) && !models.some((entry) => entry.id.toLowerCase() === slug.toLowerCase())
        ? { id: slug, label: "Use model slug directly" } : null;
    },
    emptyText: "Enter a complete provider/model slug to use it directly.",
    ...extra,
  };
}

export function openAiCustomCatalog(models: OpenAiCustomModel[], model: string, extra: Partial<SwitcherCatalog> & { ready?: boolean } = {}): SwitcherCatalog & { selectedName: string } {
  const { ready = true, ...rest } = extra;
  // The thread's model stays listed even when the endpoint's list can't be read.
  const catalog: OpenAiCustomModel[] = !model || models.some((entry) => entry.id === model) ? models : [{ id: model, added: false }, ...models];
  return {
    source: "Your models, then the gateway's",
    models: catalog.map((entry) => ({ id: entry.id, name: entry.id, detail: openAiCustomModelDetail(entry) || undefined })),
    selectedId: model,
    selectedName: model || "Choose a model",
    search: "always",
    searchPlaceholder: "Search or enter a model ID…",
    custom: (query) => {
      const id = query.trim();
      return !openAiCustomModelError(id, []) && !catalog.some((entry) => entry.id === id) ? { id, label: "Use this model ID" } : null;
    },
    emptyText: ready ? `Type a model ID above, or add one in Settings › Models & accounts.` : `Add an ${OPENAI_CUSTOM_NAME} API key in Settings › Models & accounts.`,
    ...rest,
  };
}

export function lmStudioCatalog(models: LMStudioModel[], model: string, extra: Partial<SwitcherCatalog> & {
  effort?: ReasoningEffort;
  onEffort?: (effort: ReasoningEffort) => void;
} = {}): SwitcherCatalog & { selectedName: string } {
  const { effort, onEffort, ...rest } = extra;
  const selected = models.find((entry) => entry.id === model);
  return {
    source: models.length ? "Local server" : "Start the LM Studio local server",
    models: models.map((entry) => ({
      id: entry.id,
      name: entry.displayName || entry.id,
      detail: entry.trainedForToolUse ? "Tool use" : "No tool-use training",
      title: entry.id,
    })),
    selectedId: model,
    selectedName: selected?.displayName || model || "Choose a model",
    search: "always",
    searchPlaceholder: "Search or enter a model identifier…",
    custom: (query) => {
      const id = query.trim();
      return id && !models.some((entry) => entry.id.toLowerCase() === id.toLowerCase()) ? { id, label: "Use model identifier" } : null;
    },
    emptyText: "Download or load a model in LM Studio, then refresh this list.",
    // A model that can't run the current effort starts at its own default.
    afterPick: (id) => {
      const entry = models.find((candidate) => candidate.id === id);
      const normalized = effort === "ultra" ? "max" : effort;
      if (!entry?.reasoningEfforts.length || !onEffort || entry.reasoningEfforts.includes(normalized as LMStudioModel["reasoningEfforts"][number])) return;
      onEffort(entry.defaultReasoningEffort ?? entry.reasoningEfforts[0]);
    },
    ...rest,
  };
}
