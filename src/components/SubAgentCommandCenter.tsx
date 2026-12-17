import { modelOptionsFor, REASONING_OPTIONS, type ChildAgentModelCatalogs } from "./subAgentModelOptions";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Info, Lock, MessageCircleQuestion, Minus, Plus, Settings2, Square, SquareArrowOutUpRight, UsersRound, X } from "lucide-react";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { ProviderLogo } from "./BrandLogos";
import { AppSelectMenu, type AppSelectOption } from "./AppSelectMenu";
import type { ReasoningEffort } from "./composer/models";
import {
  MAX_SUBAGENT_CONCURRENCY,
  automaticChildAgentSettings,
  providerDisplayName,
  type ChildAgentPolicy,
  type ChildAgentReadiness,
  type SubagentModelHint,
} from "../lib/childAgents";
import {
  describePendingSubAgentWork,
  describeSubAgentActivity,
  isSubAgentWorkerActive,
  subAgentWorkerLabel,
  summarizeSubAgentWorkers,
  type SubAgentPendingSummary,
  type SubAgentWorker,
} from "../lib/subAgentActivity";
import { autoCompactTokensError, nativeSubagentVersionAtLeast } from "../lib/threadSubagentSettings";
import { claudeCompactionModelKey, claudeNativeCompactionConflict, isClaudeDefaultModel } from "../lib/claude";
import { frontierCompactionPricingEntries, type FrontierCompactionPricingEntry } from "../lib/frontierPricing";
import { compactionPriceBoundary, compactionPricingEntry, describeCompactionPriceBoundary, modelCompactionWindows } from "../lib/modelCompactionPricing";
import { subscribeUsage } from "../lib/usageLedger";
import type { NativeSubagentOptions, ProjectSubagentSettings, Provider, SubagentCrewMode } from "../types";
import type { ModelFavorites } from "../lib/modelFavorites";
import { ComposerCrewPicker, CrewModeChoice, type ComposerCrewPickerProps } from "./SubAgentCrews";
import "./SubAgentCommandCenter.css";

/**
 * The composer's sub-agent command center.
 *
 * A single toolbar control that opens a mini window over the composer: the
 * sub-agent switch, the Mythra Code or provider-native system, and the
 * sub-agents working for this thread's current turn (plus any whose result
 * still waits on review). There is no crew to configure: the user names the
 * sub-agents they want in their message, or the agent decides, and Mythra
 * Code offers every signed-in provider.
 *
 * Three modes, and the differences are security boundaries rather than
 * conveniences — see {@link SubAgentPolicyMode}. The on/off state shown is the
 * live one, because the runtime re-reads it on every turn.
 */

/**
 * How this conversation's sub-agent policy may be changed right now.
 *
 * - `open` — nothing is frozen yet. A fresh draft, or a started thread that
 *   has never run with cross-provider sub-agents available, edits the policy
 *   the next turn will capture. Edits stay with this conversation; app and
 *   project defaults are changed in Settings.
 * - `captured` — this thread already owns a frozen policy. Its switch and
 *   system can change while the parent and all children are idle and apply
 *   from the next message; while any work is active they are read-only.
 * - `child` — this conversation is itself a sub-agent. It can never delegate,
 *   so nothing here is editable and nothing is offered.
 */
export type SubAgentPolicyMode = "open" | "captured" | "child";

/** The panel is a popover, not a modal: Escape and outside clicks dismiss it. */
export interface SubAgentCommandCenterProps {
  /** Editable draft policy, already resolved for the active scope. */
  policy: ProjectSubagentSettings;
  /** The frozen policy a started thread carries, when it captured one. */
  capturedPolicy: ChildAgentPolicy | null;
  mode: SubAgentPolicyMode;
  readiness: ChildAgentReadiness;
  /** Default and suggested models per provider; OpenRouter joins only with chosen models. */
  modelHints?: Partial<Record<Provider, SubagentModelHint>>;
  workers: SubAgentWorker[];
  /**
   * Another device's totals when `workers` may be a bounded page. Exact totals
   * replace counts derived from the shown rows; `unavailable` (an older host)
   * is never shown as zero. Local callers omit it and count their own rows.
   */
  pendingSummary?: SubAgentPendingSummary;
  /** Whether the parent conversation is starting or running. */
  parentActive?: boolean;
  /** "Chats" or the project name — where an edit would be written. */
  scopeLabel: string;
  /** The active project already carries its own sub-agent override. */
  projectOverride: boolean;
  onChange: (next: ProjectSubagentSettings) => void;
  onOpenSettings: () => void;
  onOpenAccounts?: () => void;
  onUnavailable?: (message: string) => void;
  /** Live provider catalogs used by the app's own model pickers. */
  modelCatalogs?: ChildAgentModelCatalogs;
  /** Open a child's own conversation, live or finished, in the main view. */
  onOpenWorker?: (worker: SubAgentWorker) => Promise<void>;
  /** Stop one live child without stopping its root conversation. */
  onStopWorker?: (worker: SubAgentWorker) => Promise<void>;
  /** Sign off a finished Mythra Code child on the user's behalf. */
  onAcceptWorker?: (worker: SubAgentWorker) => Promise<void>;
  /**
   * Which system delegates for this thread. `mythra` is Mythra Code's
   * cross-provider sub-agents; `native` hands delegation to the thread's own provider
   * runtime. Independent of the on/off switch. Defaults to `mythra`.
   */
  engine?: SubAgentEngine;
  /** The thread's own provider, which decides what "native" means. */
  provider?: Provider;
  /** Why native delegation cannot run here (update, sign-in, ...), when known. */
  nativeUnavailableReason?: string | null;
  /**
   * Runtime, provider and sign-in readiness only, without saved native
   * options. When supplied (even as null) it alone decides whether the
   * native system may be chosen, so a thread whose saved options are invalid
   * can still be switched to native and repaired there.
   */
  nativeSelectionUnavailableReason?: string | null;
  /** Native runtime admission limit, independent of the Mythra crew limit. */
  nativeMaxConcurrent?: number;
  /** Omitted while the host has not wired engine selection; the selector then stays hidden. */
  onEngineChange?: (engine: SubAgentEngine) => void;
  onNativeMaxConcurrentChange?: (max: number) => void;
  /**
   * This conversation's own limit on Mythra Code sub-agents in Automatic
   * mode. Omitted while the host has not wired it; the limit is then only
   * described, not editable.
   */
  onMaxConcurrentChange?: (max: number) => void;
  /** Return this conversation to the project or app default limit. */
  onMaxConcurrentReset?: () => void;
  /** Where the Automatic limit shown comes from. */
  automaticLimitSource?: "thread" | "project" | "app";
  /** The Automatic limit this conversation's last run registered, if it ran with sub-agents. */
  automaticLastRun?: number;
  /**
   * This thread's native child defaults, kept per provider so switching the
   * thread between Codex and Claude Code never loses the other's choices.
   */
  nativeOptions?: NativeSubagentOptions;
  /** Omitted while the host has not wired native options; the fields then stay hidden. */
  onNativeOptionsChange?: (options: NativeSubagentOptions) => void;
  /** Installed Claude Code version, which gates newer child models. */
  claudeVersion?: string | null;
  /** Model ids the native runtimes accept directly; falls back to {@link modelCatalogs}. */
  nativeModelCatalogs?: ChildAgentModelCatalogs;
  /** Reasoning levels each Codex model reports; missing or empty means unknown. */
  nativeReasoningEfforts?: Partial<Record<string, ReasoningEffort[]>>;
  /** The parent's model, which Codex children use when no default model is set. */
  nativeDefaultModel?: string;
  /**
   * This conversation's own compaction window, independent of delegation and
   * of either sub-agent system. Omitted means the provider default.
   */
  autoCompactTokens?: number;
  /** Identity of the conversation this panel edits; a change closes the panel. */
  contextKey?: string;
  /** Automatic sub-agents, or the crews the user builds. Omitted means automatic. */
  crewMode?: SubagentCrewMode;
  /** Omitted while the host has not wired the mode choice; it then stays hidden. */
  onCrewModeChange?: (mode: SubagentCrewMode) => void;
  /** This conversation's crew in "My crews" mode. */
  crewPicker?: Omit<ComposerCrewPickerProps, "editable" | "lockReason" | "readiness" | "modelCatalogs" | "modelFavorites" | "onToggleModelFavorite" | "onUnavailable">;
  modelFavorites?: ModelFavorites;
  onToggleModelFavorite?: (provider: Provider, model: string) => void;
}

export type SubAgentEngine = "mythra" | "native";

export type { ChildAgentModelOption as SubAgentModelOption } from "./subAgentModelOptions";

const PANEL_EXIT_MS = 180;

const DEFAULT_NATIVE_MAX_CONCURRENT = 6;
/** Layout px between the trigger and the panel; matches `calc(100% + 8px)`. */
const PANEL_GAP = 8;
/** Visual px the panel keeps clear of the viewport edge. */
const PANEL_VIEWPORT_MARGIN = 8;
/** Layout px; the panel never grows past this even with room to spare. */
const PANEL_MAX_HEIGHT = 480;
/** Below this much room above the trigger, a roomier space below wins. */
const PANEL_MIN_COMFORTABLE_HEIGHT = 160;

/**
 * Visual pixels per layout pixel. The app shell applies UI scale as CSS zoom,
 * so rectangles are visual while the panel's own lengths are layout pixels.
 */
function effectiveZoom(element: HTMLElement): number {
  const current = (element as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom;
  if (typeof current === "number" && Number.isFinite(current) && current > 0) return current;
  let zoom = 1;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const value = getComputedStyle(node).zoom;
    const factor = value.endsWith("%") ? Number.parseFloat(value) / 100 : Number.parseFloat(value);
    if (Number.isFinite(factor) && factor > 0) zoom *= factor;
  }
  return zoom;
}

/** Providers whose own runtime can start same-provider sub-agents. */
type NativeProvider = Extract<Provider, "openai" | "claude">;

function nativeProviderFor(provider: Provider | undefined): NativeProvider | null {
  return provider === "openai" || provider === "claude" ? provider : null;
}

function nativeRuntimeName(provider: NativeProvider): string {
  return provider === "openai" ? "Codex CLI" : "Claude Code";
}

function clampNativeLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_NATIVE_MAX_CONCURRENT;
  return Math.min(MAX_SUBAGENT_CONCURRENCY, Math.max(1, Math.round(Number(value))));
}

type NativeOptionsKey = keyof NativeSubagentOptions;
type NativeOptionField = "model" | "reasoningEffort" | "autoCompactTokens";

function nativeOptionsKey(provider: NativeProvider): NativeOptionsKey {
  return provider === "openai" ? "codex" : "claude";
}

type NativeOptionPatch = Partial<Record<NativeOptionField, string | number | undefined>>;

/**
 * Sets or clears fields for one provider in a single update. The other
 * provider's entry is carried through untouched, and a cleared field is
 * removed rather than kept as an empty value, so "provider default" really
 * means nothing is sent.
 */
function withNativeOptions(
  options: NativeSubagentOptions | undefined,
  key: NativeOptionsKey,
  patch: NativeOptionPatch,
): NativeSubagentOptions {
  const entry = Object.fromEntries(Object.entries({ ...options?.[key], ...patch })
    .filter(([, current]) => current !== undefined && current !== ""));
  const next: NativeSubagentOptions = { ...options };
  if (Object.keys(entry).length) (next as Record<NativeOptionsKey, unknown>)[key] = entry;
  else delete next[key];
  return next;
}

/** Claude Code first accepts Haiku 5.5 as a child model in this release. */
const HAIKU_5_5 = "claude-haiku-5-5";
const HAIKU_5_5_MIN_CLAUDE = [2, 1, 293] as const;
const HAIKU_5_5_UPDATE = `Haiku 5.5 needs Claude Code ${HAIKU_5_5_MIN_CLAUDE.join(".")} or newer. Update Claude Code to use it for child agents.`;

/** A full Claude model id, rather than "provider chooses" or a family alias. */
/** Dated and context-suffixed ids share the gate, matching the runtime check. */
function isHaiku55(model: string): boolean {
  return model.trim().toLowerCase().startsWith(HAIKU_5_5);
}

/**
 * The thread provider's own catalog, plus the provider-default entry. Haiku
 * 5.5 is always listed for Claude so an outdated fallback catalog cannot hide
 * it, and it is offered only on a runtime that can actually start it.
 */
function nativeModelOptions(
  provider: NativeProvider,
  catalogs: SubAgentCommandCenterProps["modelCatalogs"],
  saved: string,
  haikuSupported: boolean,
): AppSelectOption[] {
  const options = modelOptionsFor(provider, catalogs);
  if (provider === "claude" && !options.some((option) => isHaiku55(option.value))) {
    const olderHaiku = options.findIndex((option) => option.value === "claude-haiku-4-5");
    options.splice(olderHaiku >= 0 ? olderHaiku : options.length, 0, {
      value: HAIKU_5_5,
      label: "Haiku 5.5",
      detail: HAIKU_5_5,
      icon: <ProviderLogo provider="claude" size={11} />,
    });
  }
  // The native catalog uses concrete model IDs. Only hide the raw Default
  // aliases, never the named model a Default alias happens to resolve to.
  const hiddenDefault = provider === "claude"
    && (catalogs?.hiddenClaudeModelIds?.includes(saved)
      || isClaudeDefaultModel(saved, catalogs?.claude?.find((entry) => entry.id === saved)?.label));
  if (saved && !hiddenDefault && !options.some((option) => option.value === saved)) {
    options.unshift({
      value: saved,
      label: saved,
      detail: "Previously configured model",
      icon: <ProviderLogo provider={provider} size={11} />,
    });
  }
  if (provider === "claude" && !haikuSupported) {
    options.forEach((option, index) => {
      if (isHaiku55(option.value)) options[index] = { ...option, detail: `Needs Claude Code ${HAIKU_5_5_MIN_CLAUDE.join(".")}+`, disabled: true };
    });
  }
  return [
    { value: "", label: "Provider chooses", detail: `${nativeRuntimeName(provider)} picks the model` },
    ...options,
  ];
}

function describeTokenWindow(tokens: number): string {
  if (tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M tokens`;
  if (tokens % 1_000 === 0) return `${tokens / 1_000}K tokens`;
  return `${tokens.toLocaleString("en-US")} tokens`;
}

/** Select value for a stored window that is present but not a valid choice. */
const INVALID_COMPACTION = "invalid";

/** A stored window as a select value: omitted, a valid choice, or invalid. */
function compactionValue(saved: number | undefined): string {
  if (saved === undefined) return "";
  return autoCompactTokensError(saved) ? INVALID_COMPACTION : String(saved);
}

/**
 * Provider default plus model-specific published price boundaries, manual
 * windows and any valid custom window
 * already saved. An invalid stored value (such as a corrupt zero) is shown as
 * exactly that, never as a working window. When the runtime has no such
 * setting, every window stays visible but unavailable, while Provider default
 * remains selectable so an old value can still be cleared.
 */
function compactionChoices(saved: number | undefined, entry: FrontierCompactionPricingEntry | undefined, unavailable?: string): AppSelectOption[] {
  const windows = modelCompactionWindows(entry);
  const priceBoundary = compactionPriceBoundary(entry);
  const options: AppSelectOption[] = [
    { value: "", label: "Provider default", detail: "The provider decides when to compact" },
    ...windows.map((tokens) => ({
      value: String(tokens),
      label: describeTokenWindow(tokens),
      ...(tokens === priceBoundary ? { detail: "Published API price boundary; not a cost cap" }
        : tokens === 1_000_000 ? { detail: "Requested window; model limits still apply" } : {}),
    })),
  ];
  if (saved !== undefined && autoCompactTokensError(saved)) {
    options.splice(1, 0, { value: INVALID_COMPACTION, label: "Invalid saved value", detail: "Choose a window or Provider default", disabled: true });
  } else if (saved !== undefined && !windows.includes(saved)) {
    options.splice(1, 0, { value: String(saved), label: describeTokenWindow(saved), detail: "Previously configured" });
  }
  return unavailable
    ? options.map((option) => (option.value === "" ? option : { ...option, detail: unavailable, disabled: true }))
    : options;
}

/** What is wrong with a stored window, if anything, and how to fix it. */
function compactionIssue(saved: number | undefined, unsupportedBy?: string): string | null {
  if (saved === undefined) return null;
  if (autoCompactTokensError(saved)) return "The saved compaction window is not valid. Choose a window or Provider default.";
  return unsupportedBy ? `${unsupportedBy} has no compaction setting. Choose Provider default to clear the saved window.` : null;
}

function compactionLabel(saved: number | undefined): string {
  if (saved === undefined) return "provider default";
  return autoCompactTokensError(saved) ? "an invalid saved value" : describeTokenWindow(saved);
}

/**
 * Levels a Codex model reports. A present entry is authoritative, and an
 * empty one means the model takes no level at all; a missing entry (or no
 * model) is unknown, which never counts as support.
 */
function reportedEfforts(
  efforts: Partial<Record<string, ReasoningEffort[]>> | undefined,
  model: string,
): ReasoningEffort[] | null {
  if (!model || !efforts || !Object.hasOwn(efforts, model)) return null;
  return efforts[model] ?? [];
}

/**
 * Codex reasoning defaults. Provider default is always available; a level is
 * offered only when the model that would run reports it, and the rest stay
 * visible but unavailable with the reason.
 */
function nativeReasoningOptions(
  supported: ReasoningEffort[] | null,
  modelLabel: string,
  explicitModel: boolean,
): AppSelectOption[] {
  const unavailable = supported
    ? supported.length ? `Not offered by ${modelLabel}` : `${modelLabel} takes no reasoning level`
    : modelLabel ? `Not confirmed for ${modelLabel}` : "Model levels not reported";
  return [
    {
      value: "",
      label: "Provider default",
      detail: explicitModel ? `${modelLabel}'s own default level` : "Parent's level unless your Codex CLI config sets one",
    },
    ...REASONING_OPTIONS.map((option) => (supported?.includes(option.value as ReasoningEffort)
      ? option
      : { ...option, detail: unavailable, disabled: true })),
  ];
}

/**
 * Which model a native worker is on, as far as its provider has said. Only an
 * execution report confirms the model; a configured or requested one is
 * labelled as such, and an unlabelled model is never presented as fact.
 */
function nativeWorkerModel(worker: SubAgentWorker): { text: string; confirmed: string | null; requested: string | null } {
  const confirmed = worker.modelSource === "execution" ? worker.model?.trim() || null : null;
  const requested = worker.requestedModel?.trim() || (worker.modelSource === "configured" ? worker.model?.trim() || null : null);
  return {
    text: confirmed ?? (requested ? `${requested} requested, unconfirmed` : "model not reported"),
    confirmed,
    requested,
  };
}

/** Truthful delivery wording: queued is never shown as delivered. */
function mailStateLabel(message: NonNullable<SubAgentWorker["mail"]>["recent"][number]): string {
  if (message.direction === "toParent") {
    const read = message.state === "unread" ? "unread by parent" : "read by parent";
    if (message.kind !== "question") return read;
    return `${read} · ${message.answeredAt ? "answered" : message.closedAt ? "closed by sign-off, not answered" : "awaiting answer"}`;
  }
  if (message.state === "queued") return "queued, not delivered";
  if (message.state === "delivering") return "delivery in progress, unconfirmed";
  if (message.state === "delivered") return message.via === "read" ? "read by sub-agent" : message.via === "turn" ? "delivered in a follow-up turn" : message.via === "steer" ? "runtime acknowledged guidance" : "delivered";
  if (message.uncertain) return `${message.state === "cancelled" ? "cancelled · " : ""}delivery unconfirmed; may have reached the sub-agent${message.reason ? ` · ${message.reason}` : ""}`;
  if (message.state === "failed") return message.reason ? `delivery failed · ${message.reason}` : "delivery failed";
  return message.reason ? `cancelled · ${message.reason}` : "cancelled";
}

function workerDetailsKey(worker: SubAgentWorker): string {
  return `${worker.id}\u0000${worker.createdAt}\u0000${worker.activationId ?? ""}\u0000${worker.manualAttemptId ?? ""}\u0000${worker.resultRevision ?? ""}`;
}

// Memoized: its props are stable, so app-shell renders skip this panel.
export const SubAgentCommandCenter = memo(function SubAgentCommandCenter(props: SubAgentCommandCenterProps) {
  const { onUnavailable } = props;
  const [open, setOpen] = useState(false);
  const [panelPresent, setPanelPresent] = useState(false);
  const [workerAction, setWorkerAction] = useState<{ workerId: string; kind: "stop" | "open" | "accept" } | null>(null);
  const [workerActionError, setWorkerActionError] = useState<string | null>(null);
  const [compactInfoOpen, setCompactInfoOpen] = useState(false);
  const [workerDetailsOpen, setWorkerDetailsOpen] = useState<string | null>(null);
  const [compactionPricing, setCompactionPricing] = useState<readonly FrontierCompactionPricingEntry[]>([]);
  useEffect(() => {
    if (!open) return;
    const read = () => setCompactionPricing(frontierCompactionPricingEntries());
    const unsubscribe = subscribeUsage(read);
    read();
    return unsubscribe;
  }, [open]);
  const workerDetailsIdBase = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const acceptedFocusRef = useRef<string | null>(null);
  const workerActionEpochRef = useRef(0);
  const actionContextRef = useRef(props.contextKey);
  if (actionContextRef.current !== props.contextKey) acceptedFocusRef.current = null;
  actionContextRef.current = props.contextKey;
  const closeTimerRef = useRef<number | null>(null);
  const panelId = useId();

  const { policy, capturedPolicy, mode, readiness, workers, onChange } = props;
  // The badge and safety state count every worker; the list shows only this
  // turn's (live, or started or finished during it). Earlier unresolved work
  // stays in Tools → Sub-agents.
  const counts = useMemo(() => summarizeSubAgentWorkers(workers), [workers]);
  const listedWorkers = useMemo(() => workers.some((worker) => worker.earlierTurn) ? workers.filter((worker) => !worker.earlierTurn) : workers, [workers]);
  const listedCounts = useMemo(() => listedWorkers === workers ? counts : summarizeSubAgentWorkers(listedWorkers), [counts, listedWorkers, workers]);
  const earlierWaiting = workers.length > listedWorkers.length;
  useLayoutEffect(() => {
    const acceptedId = acceptedFocusRef.current;
    if (!acceptedId) return;
    if (!open) { acceptedFocusRef.current = null; return; }
    if (workers.some((worker) => worker.id === acceptedId && worker.review === "awaiting")) return;
    // Restore focus after React removes the Accept button, including an
    // automatic archive that completes after the acceptance promise resolves.
    if (panelRef.current && !panelRef.current.contains(document.activeElement)) {
      panelRef.current.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    acceptedFocusRef.current = null;
  }, [open, workers]);
  /** This thread already owns a captured, thread-specific roster. */
  const captured = mode === "captured";
  /** A sub-agent conversation, which may never delegate again. */
  const isChild = mode === "child";
  const statusUnknown = workers.some((worker) => worker.status === "unknown");
  const unknownWithoutConversation = workers.some((worker) => worker.status === "unknown" && worker.canOpen === false);
  const crewActive = Boolean(props.parentActive) || counts.active > 0 || statusUnknown;
  /** Whether the destination roster and the parallel limit may be edited. */
  const editable = mode === "open" || (captured && !crewActive);
  // The system choice, the main switch and every limit describe how the
  // current run was admitted, so they hold still while any of it is running,
  // including on a thread that has not captured a roster yet.
  const runLocked = crewActive;
  const engine: SubAgentEngine = props.engine ?? "mythra";
  const native = !isChild && engine === "native";
  const nativeProvider = nativeProviderFor(props.provider);
  const nativeName = nativeProvider ? nativeRuntimeName(nativeProvider) : null;
  const unsupportedProviderReason = props.provider && !nativeProvider
    ? `${providerDisplayName(props.provider)} has no native sub-agents. Native mode needs an OpenAI (Codex CLI) or Claude Code thread.`
    : null;
  /** Everything that would stop the next native turn, saved options included. */
  const nativeUnavailable = props.nativeUnavailableReason?.trim() || unsupportedProviderReason;
  /** What stops choosing native at all; invalid saved options are fixed inside it. */
  const nativeSelectionBlocked = unsupportedProviderReason
    || (props.nativeSelectionUnavailableReason !== undefined
      ? props.nativeSelectionUnavailableReason?.trim() || null
      : nativeUnavailable);
  const nativeMax = clampNativeLimit(props.nativeMaxConcurrent);
  const showEngineSelector = !isChild && Boolean(props.onEngineChange);
  const engineGroupName = useId();
  const nativeReasonId = useId();
  const lockNoteId = useId();
  const compactInfoId = useId();
  // Native options only exist for a provider that has native agents, and they
  // follow the same locks as the native limit: frozen while anything runs and
  // inert while delegation is off. Editing one never turns delegation on.
  const nativeKey = nativeProvider ? nativeOptionsKey(nativeProvider) : null;
  const nativeOptionsShown = native && Boolean(nativeKey) && Boolean(props.onNativeOptionsChange);
  const nativeOptionsEditable = nativeOptionsShown && !runLocked && policy.enabled;
  const providerOptions = nativeKey ? props.nativeOptions?.[nativeKey] : undefined;
  const savedNativeModel = providerOptions?.model?.trim() ?? "";
  // Claude applies a child window to one exact model; Codex has no separate
  // child window, so a saved Codex value is only ever offered for removal.
  const savedChildCompact = props.nativeOptions?.claude?.autoCompactTokens;
  const savedCodexChildCompact = props.nativeOptions?.codex?.autoCompactTokens;
  const parentModel = props.nativeDefaultModel?.trim() ?? "";
  const pricingFor = (provider: Provider | undefined, model: string) => compactionPricingEntry(provider, model, compactionPricing,
    provider && props.modelCatalogs?.[provider]?.find((entry) => entry.id === model)?.resolvedModel);
  const childPricing = pricingFor(nativeProvider ?? undefined, savedNativeModel);
  const childCompactChoices = useMemo(() => compactionChoices(savedChildCompact, childPricing), [savedChildCompact, childPricing]);
  const childCompactIssue = compactionIssue(savedChildCompact);
  // The same rule the runtime admits native turns by: a child window needs
  // supported explicit models on both sides, and one model has one window.
  const childCompactConflict = savedChildCompact !== undefined && !childCompactIssue
    ? claudeNativeCompactionConflict(parentModel, props.autoCompactTokens, savedNativeModel, savedChildCompact)
    : null;
  const childModelKey = claudeCompactionModelKey(savedNativeModel);
  // Only an equal window is shared without conflict; a different one is blocked above.
  const childSharesParentWindow = savedChildCompact !== undefined && !childCompactIssue && !childCompactConflict
    && childModelKey !== null && childModelKey === claudeCompactionModelKey(parentModel);
  const savedCodexEffort = props.nativeOptions?.codex?.reasoningEffort ?? "";
  const haikuSupported = nativeSubagentVersionAtLeast(props.claudeVersion, HAIKU_5_5_MIN_CLAUDE);
  const nativeCatalogs = props.nativeModelCatalogs ?? props.modelCatalogs;
  const nativeModelChoices = useMemo(
    () => (nativeProvider ? nativeModelOptions(nativeProvider, nativeCatalogs, savedNativeModel, haikuSupported) : []),
    [haikuSupported, nativeCatalogs, nativeProvider, savedNativeModel],
  );
  // Without a default child model, Codex children run on the parent's model,
  // so that model's reported levels decide which defaults are valid.
  const codexEffortModel = savedNativeModel || props.nativeDefaultModel?.trim() || "";
  const modelLabelFor = (model: string) => (model && nativeModelChoices.find((option) => option.value === model)?.label) || model;
  const codexModelLabel = modelLabelFor(codexEffortModel);
  const codexSupportedEfforts = nativeProvider === "openai" ? reportedEfforts(props.nativeReasoningEfforts, codexEffortModel) : null;
  const reasoningChoices = useMemo(
    () => nativeReasoningOptions(codexSupportedEfforts, codexModelLabel, Boolean(savedNativeModel)),
    [codexModelLabel, codexSupportedEfforts, savedNativeModel],
  );
  /** A saved level the model that would run reports it cannot take. */
  const unsupportedCodexEffort = Boolean(savedCodexEffort && codexSupportedEfforts && !codexSupportedEfforts.includes(savedCodexEffort));
  /** A saved level nobody has confirmed; the runtime decides at the next turn. */
  const unconfirmedCodexEffort = Boolean(savedCodexEffort && !codexSupportedEfforts);
  const setNativeOptions = (patch: NativeOptionPatch) => {
    if (!nativeOptionsEditable || !nativeKey) return;
    props.onNativeOptionsChange?.(withNativeOptions(props.nativeOptions, nativeKey, patch));
  };
  // Removing a window Codex cannot use is a repair, not a delegation setting,
  // so it is allowed with delegation off; only active work locks it.
  const clearCodexChildCompact = () => {
    if (runLocked || !props.onNativeOptionsChange) return;
    props.onNativeOptionsChange(withNativeOptions(props.nativeOptions, "codex", { autoCompactTokens: undefined }));
  };
  const setNativeModel = (model: string) => {
    // A saved level the new model reports it cannot take is cleared in the same
    // update, so the thread never holds a pair the next turn would reject.
    const nextModel = model || props.nativeDefaultModel?.trim() || "";
    const nextEfforts = nativeProvider === "openai" ? reportedEfforts(props.nativeReasoningEfforts, nextModel) : null;
    if (savedCodexEffort && nextEfforts && !nextEfforts.includes(savedCodexEffort)) {
      setNativeOptions({ model, reasoningEffort: undefined });
      onUnavailable?.(`${modelLabelFor(nextModel)} does not offer that reasoning level, so child reasoning is back to the provider default.`);
      return;
    }
    setNativeOptions({ model });
  };
  /** The user picks a crew; the agent may use only its members. */
  const userCrews = !isChild && !native && props.crewMode === "crews" && Boolean(props.crewPicker);
  const maxConcurrent = captured && crewActive
    ? (capturedPolicy?.maxConcurrent ?? policy.maxConcurrent)
    : userCrews ? props.crewPicker!.maxConcurrent : policy.maxConcurrent;
  // The main switch is read fresh every turn, including captured threads.
  // It re-locks with the
  // rest of the controls while work is active.
  const delegationOn = !isChild && policy.enabled;
  // The crew is built from every signed-in provider; the parent picks the
  // provider and model of each spawn from what the user asked for.
  const availableProviders = useMemo(
    () => isChild ? [] : [...new Set(automaticChildAgentSettings(readiness, 1, props.modelHints).targets.map((target) => target.provider))],
    [isChild, props.modelHints, readiness],
  );
  const dimmed = !delegationOn;
  const setPanelNode = useCallback((node: HTMLDivElement | null) => {
    panelRef.current = node;
  }, []);

  // The composer is not always at the bottom of the window (an empty thread
  // centres it), so the panel's height comes from the room actually left
  // between the trigger and the viewport edge, never from a fixed share of the
  // window. Content past that height scrolls inside the panel as before.
  const fitPanelToViewport = useCallback(() => {
    const panel = panelRef.current;
    const anchor = rootRef.current;
    if (!panel || !anchor) return;
    const zoom = effectiveZoom(anchor);
    const rect = anchor.getBoundingClientRect();
    const gap = PANEL_GAP * zoom;
    const above = rect.top - gap - PANEL_VIEWPORT_MARGIN;
    const below = window.innerHeight - rect.bottom - gap - PANEL_VIEWPORT_MARGIN;
    const placeBelow = above < PANEL_MIN_COMFORTABLE_HEIGHT * zoom && below > above;
    const room = Math.max(0, placeBelow ? below : above) / zoom;
    panel.style.setProperty("--sa-panel-max-height", `${Math.floor(Math.min(PANEL_MAX_HEIGHT, room))}px`);
    panel.dataset.placement = placeBelow ? "below" : "above";
    // Horizontally the panel keeps its normal width and left alignment, and
    // only narrows to the viewport or slides left as far as needed to keep the
    // same margin from the right edge. Both values depend on the viewport and
    // trigger alone, never on the panel's previous offset.
    // It stays inside the composer: its right edge never passes the
    // composer's right edge (nor the window's margin), so it reads as part of
    // the box it opened from instead of overhanging the transcript.
    const composer = anchor.closest<HTMLElement>(".composer")?.getBoundingClientRect();
    const edge = Math.min(window.innerWidth - PANEL_VIEWPORT_MARGIN, composer ? composer.right : Number.POSITIVE_INFINITY);
    const start = Math.max(PANEL_VIEWPORT_MARGIN, composer ? composer.left : 0);
    const maxWidth = Math.max(0, Math.floor((edge - start) / zoom));
    panel.style.setProperty("--sa-panel-max-width", `${maxWidth}px`);
    // offsetWidth is rounded and ignores the opening transform; one extra
    // pixel covers a fractional used width.
    const width = Math.min(panel.offsetWidth + 1, maxWidth);
    const offset = Math.max(
      Math.ceil((start - rect.left) / zoom),
      Math.min(0, Math.floor((edge - rect.left) / zoom - width)),
    );
    panel.style.setProperty("--sa-panel-offset-x", `${offset}px`);
  }, []);

  // Measured before paint, so the panel never appears at an overflowing size
  // first. It then follows window resizes and scrolling of anything outside
  // it; scrolling its own content cannot move the trigger.
  //
  // The trigger also moves when the composer around it reflows (a queued
  // prompt appearing or leaving, an error banner) with no window event at all.
  // Any such move resizes one of the trigger's ancestors, so the chain up to
  // the body is observed and re-fitted in the same frame. The panel is
  // absolutely positioned, so its own height never resizes an ancestor and
  // cannot feed back into this observer.
  useLayoutEffect(() => {
    if (!open) return;
    fitPanelToViewport();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => fitPanelToViewport());
    for (let node: HTMLElement | null = rootRef.current; observer && node && node !== document.body; node = node.parentElement) {
      observer.observe(node);
    }
    let frame: number | null = null;
    const schedule = (event: Event) => {
      if (event.type === "scroll" && panelRef.current?.contains(event.target as Node)) return;
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        fitPanelToViewport();
      });
    };
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [fitPanelToViewport, open]);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);

  const show = useCallback(() => {
    clearCloseTimer();
    setPanelPresent(true);
    setOpen(true);
  }, [clearCloseTimer]);

  const finishClose = useCallback(() => {
    clearCloseTimer();
    setPanelPresent(false);
  }, [clearCloseTimer]);

  const close = useCallback(() => {
    setOpen(false);
    setWorkerActionError(null);
    setCompactInfoOpen(false);
    setWorkerDetailsOpen(null);
    clearCloseTimer();
    // CSS animationend normally removes the panel. This fallback also covers
    // reduced-motion environments and a window losing focus mid-animation.
    closeTimerRef.current = window.setTimeout(finishClose, PANEL_EXIT_MS);
  }, [clearCloseTimer, finishClose]);

  // Dismissal returns to the trigger. Navigation uses close() so the newly
  // opened conversation or settings surface keeps its own focus.
  const dismiss = useCallback(() => {
    close();
    triggerRef.current?.focus();
  }, [close]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  // A popover opened for one conversation must not remain open after the user
  // switches to another and accidentally stage an edit against the new crew.
  const previousSessionIdRef = useRef(capturedPolicy?.sessionId);
  useEffect(() => {
    const nextSessionId = capturedPolicy?.sessionId;
    if (previousSessionIdRef.current === nextSessionId) return;
    previousSessionIdRef.current = nextSessionId;
    workerActionEpochRef.current += 1;
    setWorkerAction(null);
    setWorkerActionError(null);
    acceptedFocusRef.current = null;
    if (open) close();
  }, [capturedPolicy?.sessionId, close, open]);

  // The session id only exists once a roster is captured. The host's own
  // conversation key also covers switching between uncaptured threads.
  const previousContextKeyRef = useRef(props.contextKey);
  useEffect(() => {
    if (previousContextKeyRef.current === props.contextKey) return;
    previousContextKeyRef.current = props.contextKey;
    workerActionEpochRef.current += 1;
    setWorkerAction(null);
    setWorkerActionError(null);
    acceptedFocusRef.current = null;
    setWorkerDetailsOpen(null);
    if (open) close();
  }, [close, open, props.contextKey]);

  const openWorker = useCallback(async (worker: SubAgentWorker) => {
    if (!props.onOpenWorker || workerAction) return;
    const contextKey = props.contextKey;
    const epoch = ++workerActionEpochRef.current;
    const current = () => actionContextRef.current === contextKey && workerActionEpochRef.current === epoch;
    setWorkerActionError(null);
    setWorkerAction({ workerId: worker.id, kind: "open" });
    try {
      await props.onOpenWorker(worker);
      // The child's conversation is now in front of the user; leaving the
      // command center open over it would cover what they asked to see.
      if (current()) close();
    } catch (reason) {
      if (current()) setWorkerActionError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (current()) setWorkerAction(null);
    }
  }, [close, props, workerAction]);

  const stopWorker = useCallback(async (worker: SubAgentWorker) => {
    if (!props.onStopWorker || workerAction) return;
    const contextKey = props.contextKey;
    const epoch = ++workerActionEpochRef.current;
    const current = () => actionContextRef.current === contextKey && workerActionEpochRef.current === epoch;
    setWorkerActionError(null);
    setWorkerAction({ workerId: worker.id, kind: "stop" });
    try {
      await props.onStopWorker(worker);
    } catch (reason) {
      if (current()) setWorkerActionError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (current()) setWorkerAction(null);
    }
  }, [props, workerAction]);

  const acceptWorker = useCallback(async (worker: SubAgentWorker) => {
    if (!props.onAcceptWorker || workerAction) return;
    const contextKey = props.contextKey;
    const epoch = ++workerActionEpochRef.current;
    const current = () => actionContextRef.current === contextKey && workerActionEpochRef.current === epoch;
    setWorkerActionError(null);
    setWorkerAction({ workerId: worker.id, kind: "accept" });
    acceptedFocusRef.current = worker.id;
    try {
      await props.onAcceptWorker(worker);
      if (!current()) return;
      // Sign-off can remove this row immediately through automatic archive.
      // Keep keyboard focus in the open panel when its button disappears.
      if (panelRef.current && !panelRef.current.contains(document.activeElement)) {
        panelRef.current.querySelector<HTMLElement>("[data-autofocus]")?.focus();
      }
    } catch (reason) {
      if (current()) {
        acceptedFocusRef.current = null;
        setWorkerActionError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      if (current()) setWorkerAction(null);
    }
  }, [props, workerAction]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    // Capture phase + stopPropagation: Escape closes this panel and never
    // reaches the app-level handler that stops the running turn.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A nested Mythra Code select gets the first Escape so it can close without
      // dismissing the entire command center around it.
      if (panelRef.current?.querySelector("[data-app-select-open='true'], [data-sa-nested-open='true']")) return;
      // So does inline UI that owns Escape while focus is anywhere inside it
      // (the whole "Save as new crew" form, not just its name field).
      if (event.target instanceof Element && event.target.closest("[data-sa-escape-owner]") && panelRef.current?.contains(event.target)) return;
      event.stopPropagation();
      dismiss();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [close, dismiss, open]);

  // Move focus into the panel on open so keyboard users land inside it, and
  // keep Tab from escaping into the composer behind it.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    panel.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])",
      ));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    panel.addEventListener("keydown", onKeyDown);
    return () => panel.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // OFF is the next-turn admission policy, not proof that an existing or
  // unexpectedly reported worker stopped. Keep both facts visible without
  // presenting the unrelated saved Mythra concurrency limit as a native cap.
  const confirmedActive = counts.starting + counts.working;
  const unknownNote = statusUnknown ? ` · ${counts.unknown} status unknown` : "";
  const summary = props.pendingSummary;
  const rowPending = (counts.questions ?? 0) + (counts.pendingResults ?? 0);
  const pendingCounts = summary?.kind === "exact" ? { questions: summary.questions, pendingResults: summary.results } : counts;
  const pending = summary?.kind === "exact" ? summary.questions + summary.results : rowPending;
  // An older host reports no totals. Its shown rows can only give a lower
  // bound, so say what is known instead of a confident count or zero.
  const pendingUnknown = summary?.kind === "unavailable";
  const pendingDescription = pendingUnknown
    ? `${rowPending ? `At least ${describePendingSubAgentWork(counts)}. ` : ""}Pending question and result totals aren’t available from the other device. Refresh or update Mythra Code there to see them here.`
    : describePendingSubAgentWork(pendingCounts);
  const pendingLabel = pendingUnknown ? rowPending ? `${rowPending}+ pending` : "pending ?" : `${pending} pending`;
  const windowNote = summary?.kind === "exact" && summary.total > summary.shown
    ? `Showing ${summary.shown} of ${summary.total} sub-agents. Those waiting on the parent are listed first.`
    : summary?.kind === "unavailable" && summary.truncated ? `Showing the first ${summary.shown} sub-agents; more are on the other device.` : "";
  const showPending = pending > 0 || pendingUnknown;
  // The trigger reads as a value (03 P4): "Off", "Auto · 3", "Review crew · 2",
  // or "2 of 3 working" while sub-agents run. The leading words sit in
  // .sa-trigger-word so a narrow composer can drop them to the number; the
  // accessible name always spells out the whole state.
  const unknownWords = delegationOn ? unknownNote : "";
  const triggerParts: { word: string; value: string } = !delegationOn
    ? statusUnknown
      ? { word: "", value: `${counts.starting + counts.working > 0 ? `Off · ${counts.starting + counts.working} active` : "Off"} · status unknown` }
      : { word: "", value: counts.active > 0 ? `Off · ${counts.active} active` : "Off" }
    : confirmedActive > 0
      ? { word: "", value: `${confirmedActive} of ${native ? nativeMax : maxConcurrent}` }
    : native
      ? nativeUnavailable ? { word: "", value: "Native unavailable" } : { word: "Native · ", value: String(nativeMax) }
    : userCrews && props.crewPicker!.edited && (props.crewPicker!.orphaned || !props.crewPicker!.selectedCrew)
      ? { word: "Unsaved crew · ", value: String(maxConcurrent) }
    : userCrews && props.crewPicker!.selectedCrew
      ? { word: `${props.crewPicker!.selectedCrew.name}${props.crewPicker!.edited ? "*" : ""} · `, value: String(maxConcurrent) }
      : { word: "Auto · ", value: String(maxConcurrent) };
  const triggerLive = delegationOn && confirmedActive > 0;
  const triggerLabel = `${triggerParts.word}${triggerParts.value}${triggerLive ? " working" : ""}${unknownWords}`;
  const lockedNow = !editable || runLocked;
  const lockReason = isChild
    ? "A sub-agent can't start sub-agents of its own"
    : "Locked while this run or a sub-agent is working";
  const nativeLimitEditable = native && !runLocked && Boolean(props.onNativeMaxConcurrentChange);
  const setNativeMax = (next: number) => props.onNativeMaxConcurrentChange?.(clampNativeLimit(next));
  // Automatic mode's own stepper. It stays usable while sub-agents are off,
  // so the limit can be set before switching them on.
  const automaticLimitShown = !isChild && !native && !userCrews && Boolean(props.onMaxConcurrentChange);
  const automaticLimitEditable = automaticLimitShown && editable && !runLocked;
  const setAutomaticMax = (next: number) => props.onMaxConcurrentChange?.(clampNativeLimit(next));
  /** The last run's limit differs from the one the next message will use. */
  const automaticLastRun = !crewActive && props.automaticLastRun !== undefined && props.automaticLastRun !== maxConcurrent
    ? props.automaticLastRun : undefined;
  const automaticSourceNote = props.automaticLimitSource === "thread"
    ? `Set for ${props.scopeLabel}.`
    : `${props.automaticLimitSource === "project" ? "Project default. " : props.automaticLimitSource === "app" ? "App default. " : ""}A change applies to ${props.scopeLabel} only.`;
  const automaticResettable = automaticLimitEditable && props.automaticLimitSource === "thread" && Boolean(props.onMaxConcurrentReset);

  return (
    <div className="subagent-control" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`toolbar-button agents-button ${delegationOn ? "enabled" : ""} ${confirmedActive > 0 ? "live" : ""}${native && delegationOn && nativeUnavailable && confirmedActive === 0 ? " native-unavailable" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`Sub-agents: ${triggerLabel}${showPending ? ` · ${pendingDescription}` : ""}`}
        title={isChild
          ? "This conversation is a sub-agent, so it cannot start sub-agents of its own."
          : captured && crewActive
            ? "This thread's sub-agents are locked while its parent or a sub-agent is working."
            : runLocked
              ? "Sub-agent mode and limits are locked while this thread or a sub-agent is working."
            : native && delegationOn && nativeUnavailable
              ? `Native sub-agents can’t start. ${/[.!?]$/.test(nativeUnavailable) ? nativeUnavailable : `${nativeUnavailable}.`} Open to change the mode or what it needs.`
            : `${delegationOn ? "Sub-agents are on" : "Sub-agents are off"} for this thread. Open to see this turn's sub-agents.`}
        onClick={() => (open ? dismiss() : show())}
      >
        {/* No viewBox on purpose: the rect is measured in real pixels, so the
            glowing corners stay the button's own radius however wide the label
            makes it. The provider-logo traces inside the panel are separate. */}
        {confirmedActive > 0 && (
          <svg className="sa-trigger-trace" aria-hidden="true" focusable="false">
            <rect className="sa-trigger-trace-halo" width="100%" height="100%" rx="9" />
            <rect className="sa-trigger-trace-outline" width="100%" height="100%" rx="9" />
          </svg>
        )}
        <span className="sa-trigger-content">
          {triggerLive
            ? <PixelWorkingMark size="sm" />
            : native && delegationOn && nativeProvider
            ? <span className="sa-trigger-provider" aria-hidden="true"><ProviderLogo provider={nativeProvider} size={13} /></span>
            : <UsersRound size={14} aria-hidden="true" />}
          <span className="sa-trigger-label" aria-hidden="true">
            {triggerParts.word && <span className="sa-trigger-word">{triggerParts.word}</span>}
            {triggerParts.value}
            {triggerLive && <span className="sa-trigger-word"> working</span>}
            {unknownWords && <span className="sa-trigger-word">{unknownWords}</span>}
          </span>
          {showPending && <span className="sa-trigger-attention" title={pendingDescription}>
            {pendingLabel}<span className="sr-only"> · {pendingDescription}</span>
          </span>}
          {lockedNow && <span className="sa-trigger-locked" title={lockReason}>
            <Lock size={12} className="sa-trigger-lock" aria-hidden="true" />
            <span className="sr-only">, {lockReason.toLowerCase()}</span>
          </span>}
          {props.projectOverride && <em className="project-override-mark">project</em>}
        </span>
      </button>

      {/* Announced while the panel is closed; the open panel has its own
          status region and two would read the same line twice. */}
      {counts.total > 0 && !open && (
        <span className="sr-only" role="status">{describeSubAgentActivity(counts)}</span>
      )}

      {panelPresent && (
        <div
          id={panelId}
          ref={setPanelNode}
          className={`subagent-panel ${open ? "" : "closing"}`}
          role="dialog"
          aria-hidden={!open || undefined}
          inert={!open || undefined}
          aria-label="Sub-agent command center"
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget && !open) finishClose();
          }}
        >
          <header className="sa-header">
            <span className="sa-header-mark" aria-hidden="true"><UsersRound size={14} /></span>
            <span className="sa-header-copy">
              <strong>Sub-agents</strong>
              <small>
                {isChild
                  ? "Sub-agent conversation"
                  : crewActive
                    ? "Working on this turn"
                    : `This turn in ${props.scopeLabel}`}
              </small>
            </span>
            <button type="button" className="sa-close" onClick={dismiss} aria-label="Close sub-agent command center" data-autofocus>
              <X size={14} />
            </button>
          </header>

          {captured && crewActive && (
            <p className="sa-locked-note" id={lockNoteId}>
              <Lock size={12} aria-hidden="true" />
              <span>
                Finish or stop the parent and every sub-agent before switching sub-agents off or changing the system.
              </span>
            </p>
          )}

          {mode === "open" && runLocked && (
            <p className="sa-locked-note" id={lockNoteId}>
              <Lock size={12} aria-hidden="true" />
              <span>The system and on/off switch unlock once the parent and every sub-agent are idle.</span>
            </p>
          )}

          {isChild && (
            <p className="sa-locked-note">
              <Lock size={12} aria-hidden="true" />
              <span>
                This conversation is itself a sub-agent. A sub-agent never starts sub-agents of its own,
                so delegation stays off here however it is configured elsewhere.
              </span>
            </p>
          )}

          <div className="sa-policy">
            {showEngineSelector && (
              <fieldset
                className="sa-engine"
                disabled={runLocked}
                aria-describedby={runLocked ? lockNoteId : undefined}
              >
                <legend className="sr-only">Sub-agent system</legend>
                <label className={`sa-engine-option ${engine === "mythra" ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name={engineGroupName}
                    value="mythra"
                    checked={engine === "mythra"}
                    onChange={() => props.onEngineChange?.("mythra")}
                  />
                  <span className="sa-engine-mark" aria-hidden="true"><UsersRound size={14} /></span>
                  <span className="sa-engine-copy">
                    <strong>Mythra Code</strong>
                    <small>{props.crewMode === "crews" ? "Your crews" : "Any signed-in provider"}</small>
                  </span>
                </label>
                <label
                  className={`sa-engine-option ${native ? "selected" : ""} ${nativeSelectionBlocked ? "unavailable" : ""}`}
                  title={nativeSelectionBlocked ?? undefined}
                >
                  <input
                    type="radio"
                    name={engineGroupName}
                    value="native"
                    checked={engine === "native"}
                    disabled={Boolean(nativeSelectionBlocked)}
                    aria-describedby={nativeSelectionBlocked ? nativeReasonId : undefined}
                    onChange={() => { if (!nativeSelectionBlocked) props.onEngineChange?.("native"); }}
                  />
                  <span className={`sa-engine-mark ${nativeProvider ?? ""}`} aria-hidden="true">
                    {nativeProvider ? <ProviderLogo provider={nativeProvider} size={13} /> : <UsersRound size={14} />}
                  </span>
                  <span className="sa-engine-copy">
                    <strong>{nativeName ? `Native ${nativeName}` : "Provider native"}</strong>
                    <small>{nativeName ? `${nativeName} picks its agents` : "Codex CLI or Claude Code"}</small>
                  </span>
                </label>
              </fieldset>
            )}

            {(nativeUnavailable || nativeSelectionBlocked) && (showEngineSelector || native) && (
              <p className="sa-engine-reason">
                <AlertTriangle size={12} aria-hidden="true" />
                {nativeSelectionBlocked && <span id={nativeReasonId}>{nativeSelectionBlocked}</span>}
                {nativeUnavailable && nativeUnavailable !== nativeSelectionBlocked && <span>{nativeUnavailable}</span>}
                {native && props.onOpenAccounts && (
                  <button type="button" onClick={() => { close(); props.onOpenAccounts?.(); }}>Models &amp; accounts</button>
                )}
              </p>
            )}

            <div className={`sa-row ${delegationOn ? "on" : ""}`}>
              <span className="sa-row-copy">
                <strong>Sub-agents</strong>
                <small>
                  {!delegationOn
                    ? "Sub-agents are off for this task."
                    : native
                      ? `${nativeName ?? "The provider"} may split work across its own parallel agents.`
                      : "The model may split work across parallel sub-agents."}
                </small>
              </span>
              {isChild ? (
                <span className="sa-readout">Off</span>
              ) : (
                <button
                  type="button"
                  role="switch"
                  aria-checked={policy.enabled}
                  aria-label="Allow sub-agent spawning"
                  aria-describedby={runLocked ? lockNoteId : undefined}
                  disabled={runLocked}
                  className={`toggle-switch ${policy.enabled ? "on" : ""}`}
                  onClick={() => onChange({ ...policy, enabled: !policy.enabled })}
                >
                  <span />
                </button>
              )}
            </div>


            {native ? (
              <div className={`sa-native ${dimmed ? "muted" : ""}`}>
                <p className="sa-native-intro">
                  {nativeProvider && (
                    <span className={`sa-native-mark ${nativeProvider}`} aria-hidden="true">
                      <ProviderLogo provider={nativeProvider} size={14} />
                    </span>
                  )}
                  <span>
                    {nativeName && nativeOptionsShown
                      ? `${nativeName} decides when to start agents and which roles they take; the options below set this thread's defaults. They stay on ${nativeName}. Switch back to Mythra Code at any time.`
                      : nativeName
                        ? `${nativeName} decides when to start agents and which of its models they use. They stay on ${nativeName}. Switch back to Mythra Code at any time.`
                        : "The thread's provider decides when to start agents and which models they use. Switch back to Mythra Code at any time."}
                  </span>
                </p>

                <div className="sa-row">
                  <span className="sa-row-copy">
                    <strong>Max running at once</strong>
                    <small>
                      {runLocked
                        ? "Locked until the parent and every sub-agent are idle."
                        : `How many agents ${nativeName ?? "the provider"} may ${nativeProvider === "claude" ? "admit" : "run"} at once (1–${MAX_SUBAGENT_CONCURRENCY}). It caps parallel agents, not total usage.`}
                    </small>
                  </span>
                  {nativeLimitEditable ? (
                    <div className="number-stepper" aria-label="Maximum concurrent native agents">
                      <button
                        type="button"
                        aria-label="Fewer concurrent native agents"
                        title="Fewer concurrent native agents"
                        disabled={!policy.enabled || nativeMax <= 1}
                        onClick={() => setNativeMax(nativeMax - 1)}
                      ><Minus size={12} /></button>
                      <strong key={nativeMax} className="sa-flash">{nativeMax}</strong>
                      <button
                        type="button"
                        aria-label="More concurrent native agents"
                        title="More concurrent native agents"
                        disabled={!policy.enabled || nativeMax >= MAX_SUBAGENT_CONCURRENCY}
                        onClick={() => setNativeMax(nativeMax + 1)}
                      ><Plus size={12} /></button>
                    </div>
                  ) : (
                    <span className="sa-readout" aria-label={`Native agent limit ${nativeMax}`}>{nativeMax}</span>
                  )}
                </div>

                {nativeOptionsShown && nativeProvider && (
                  <>
                    <fieldset
                      className="sa-native-options"
                      disabled={!nativeOptionsEditable}
                      aria-describedby={runLocked ? lockNoteId : undefined}
                    >
                      <legend className="sr-only">{`${nativeName} options for this thread`}</legend>
                      <div className="sa-native-field">
                        <span className="sa-row-copy">
                          <strong>{nativeProvider === "openai" ? "Default child model" : "Child model"}</strong>
                          <small>
                            {nativeProvider === "openai"
                              ? "Used when the parent starts an agent without naming a model; a model it names wins."
                              : "For ordinary agents, including the built-in Explore, Plan and general-purpose agents. Claude Code's own policy still applies, and the parent keeps its model."}
                          </small>
                        </span>
                        <AppSelectMenu
                          portal
                          ariaLabel={nativeProvider === "openai" ? "Default child model" : "Child model"}
                          value={savedNativeModel}
                          options={nativeModelChoices}
                          selectedDisplay={{ label: savedNativeModel, detail: "Previously configured model" }}
                          searchable={nativeModelChoices.length > 8}
                          emptyMessage="No models are available for this provider."
                          onDisabledSelect={(model) => { if (isHaiku55(model)) onUnavailable?.(HAIKU_5_5_UPDATE); }}
                          onChange={setNativeModel}
                        />
                      </div>

                      {nativeProvider === "openai" && (
                        <div className="sa-native-field">
                          <span className="sa-row-copy">
                            <strong>Default child reasoning</strong>
                            <small>
                              {savedNativeModel
                                ? `Used when the parent names no level; a level it names wins. Provider default uses ${codexModelLabel}'s own default.`
                                : "Used when the parent names no level; a level it names wins. Provider default inherits the parent's level unless your Codex CLI config sets one."}
                            </small>
                          </span>
                          <AppSelectMenu
                            portal
                            ariaLabel="Default child reasoning"
                            value={savedCodexEffort}
                            reasoningWarning
                            reasoningScope={JSON.stringify([nativeProvider, savedNativeModel])}
                            options={reasoningChoices}
                            onDisabledSelect={() => onUnavailable?.(codexSupportedEfforts
                              ? `${codexModelLabel} does not offer that reasoning level.`
                              : `${codexModelLabel || "This model"} has not reported its reasoning levels, so only the provider default is offered.`)}
                            onChange={(effort) => setNativeOptions({ reasoningEffort: effort as ReasoningEffort | "" })}
                          />
                        </div>
                      )}

                      {nativeProvider === "claude" ? (
                        <div className="sa-native-field">
                          <span className="sa-row-copy">
                            <strong>Child model compaction</strong>
                            <small>
                              Applies to the child model chosen above. A parent on the same model shares one window,
                              so a different window needs a different model.
                            </small>
                          </span>
                          <AppSelectMenu
                            portal
                            ariaLabel="Child model compaction"
                            value={compactionValue(savedChildCompact)}
                            options={childCompactChoices}
                            onChange={(tokens) => setNativeOptions({ autoCompactTokens: tokens ? Number(tokens) : undefined })}
                          />
                        </div>
                      ) : (
                        <div className="sa-native-field">
                          <span className="sa-row-copy">
                            <strong>Child compaction</strong>
                            <small>The Codex CLI currently shares the parent compaction setting with native workers. Use Mythra Code for independent worker windows.</small>
                          </span>
                          <span className="sa-readout sa-compaction-readout">
                            {`Parent: ${compactionLabel(props.autoCompactTokens)}`}
                          </span>
                        </div>
                      )}
                    </fieldset>

                    {nativeProvider === "openai" && savedCodexChildCompact !== undefined && (
                      <p className="sa-native-warn">
                        <AlertTriangle size={12} aria-hidden="true" />
                        <span>{`A saved child window (${compactionLabel(savedCodexChildCompact)}) is not used by Codex.`}</span>
                        <button
                          type="button"
                          className="sa-native-reset"
                          disabled={runLocked}
                          onClick={clearCodexChildCompact}
                        >Reset</button>
                      </p>
                    )}

                    {nativeProvider === "openai" && childPricing && <p className="sa-native-note">{describeCompactionPriceBoundary(childPricing)} Native Codex CLI workers still inherit the parent's compaction setting.</p>}

                    {nativeProvider === "claude" && childCompactIssue && (
                      <p className="sa-native-warn">
                        <AlertTriangle size={12} aria-hidden="true" />
                        <span>{childCompactIssue}</span>
                      </p>
                    )}

                    {/* The host's unavailable reason above may already be this conflict. */}
                    {nativeProvider === "claude" && childCompactConflict && childCompactConflict !== nativeUnavailable && (
                      <p className="sa-native-warn">
                        <AlertTriangle size={12} aria-hidden="true" />
                        <span>{childCompactConflict}</span>
                      </p>
                    )}

                    {nativeProvider === "claude" && childSharesParentWindow && (
                      <p className="sa-native-note">
                        {`The parent also runs ${modelLabelFor(savedNativeModel)} with the same window, so they share it.`}
                      </p>
                    )}

                    {/* The host's unavailable reason, shown above, already names
                        the first problem; these only add one it has not reached. */}
                    {!nativeUnavailable && nativeProvider === "claude" && isHaiku55(savedNativeModel) && !haikuSupported && (
                      <p className="sa-native-warn">
                        <AlertTriangle size={12} aria-hidden="true" />
                        <span>{HAIKU_5_5_UPDATE}</span>
                      </p>
                    )}

                    {!nativeUnavailable && unsupportedCodexEffort && (
                      <p className="sa-native-warn">
                        <AlertTriangle size={12} aria-hidden="true" />
                        <span>{`${codexModelLabel} does not offer this reasoning level. Choose another level or the provider default.`}</span>
                      </p>
                    )}

                    {unconfirmedCodexEffort && (
                      <p className="sa-native-note">
                        {`${codexModelLabel || "The model that will run"} has not reported its reasoning levels, so this saved level is unconfirmed. Provider default avoids the guess.`}
                      </p>
                    )}

                    {nativeProvider === "claude" && (
                      <>
                        <p className="sa-native-note sa-native-compact">
                          <span>Claude agents keep the parent's effort or their role's own; there is no separate child effort.</span>
                          <button
                            type="button"
                            className="sa-native-info"
                            aria-expanded={compactInfoOpen}
                            aria-controls={compactInfoId}
                            aria-label="About child compaction and usage"
                            title="About child compaction and usage"
                            onClick={() => setCompactInfoOpen((current) => !current)}
                          ><Info size={12} aria-hidden="true" /></button>
                        </p>
                        <p className="sa-native-note sa-native-detail" id={compactInfoId} hidden={!compactInfoOpen}>
                          A child window applies only while native mode is on. Context size is estimated, so compaction can
                          run late, overshoot or fail; 1M requests a window and does not enlarge the model's context.
                          {` ${describeCompactionPriceBoundary(childPricing)}`}
                        </p>
                      </>
                    )}
                  </>
                )}

                {nativeProvider === "claude" && (
                  <p className="sa-native-note">
                    Agents run inside the current turn. Stopping the parent stops them too.
                  </p>
                )}
              </div>
            ) : !isChild && (
              <div className={`sa-crew-choice ${dimmed ? "muted" : ""}`}>
                {props.onCrewModeChange && (
                  <CrewModeChoice compact mode={props.crewMode === "crews" ? "crews" : "automatic"} disabled={runLocked} onChange={(mode) => props.onCrewModeChange?.(mode)} />
                )}
                {userCrews ? (
                  // The user picked this conversation's crew; the agent may
                  // use only its members.
                  <ComposerCrewPicker
                    {...props.crewPicker!}
                    editable={editable && !runLocked}
                    lockReason="Finish or stop the parent and every sub-agent before changing the crew."
                    readiness={readiness}
                    modelCatalogs={props.modelCatalogs}
                    modelFavorites={props.modelFavorites}
                    onToggleModelFavorite={props.onToggleModelFavorite}
                    onUnavailable={onUnavailable}
                    onManageCrews={() => { close(); props.crewPicker!.onManageCrews(); }}
                  />
                ) : (
                  // Mythra Code builds the crew from every signed-in provider; the
                  // user asks for sub-agents in their message, or the agent decides.
                  <>
                    {automaticLimitShown && (
                      <div className="sa-row">
                        <span className="sa-row-copy">
                          <strong>Max running at once</strong>
                          <small>
                            {runLocked
                              ? "Locked until the parent and every sub-agent are idle."
                              : `${automaticSourceNote}${automaticLastRun !== undefined ? ` Last run: ${automaticLastRun}.` : ""}`}
                            {automaticResettable && (
                              <>
                                {" "}
                                <button type="button" className="sa-limit-reset" onClick={() => props.onMaxConcurrentReset?.()}>Use default</button>
                              </>
                            )}
                          </small>
                        </span>
                        {automaticLimitEditable ? (
                          <div className="number-stepper" role="group" aria-label={`Maximum sub-agents running at once in ${props.scopeLabel}`}>
                            <button
                              type="button"
                              aria-label="Fewer sub-agents at once"
                              title="Fewer sub-agents at once"
                              disabled={maxConcurrent <= 1}
                              onClick={() => setAutomaticMax(maxConcurrent - 1)}
                            ><Minus size={12} /></button>
                            <strong key={maxConcurrent} className="sa-flash" aria-hidden="true">{maxConcurrent}</strong>
                            {/* Stable, unlike the flashing number, so a change is announced. */}
                            <span className="sr-only" aria-live="polite" aria-atomic="true">{maxConcurrent} at once</span>
                            <button
                              type="button"
                              aria-label="More sub-agents at once"
                              title="More sub-agents at once"
                              disabled={maxConcurrent >= MAX_SUBAGENT_CONCURRENCY}
                              onClick={() => setAutomaticMax(maxConcurrent + 1)}
                            ><Plus size={12} /></button>
                          </div>
                        ) : (
                          <span className="sa-readout" aria-label={`Sub-agent limit ${maxConcurrent}`}>{maxConcurrent}</span>
                        )}
                      </div>
                    )}
                    <p className="sa-native-note sa-crew-hint">
                      {availableProviders.length
                        ? `Name the sub-agents you want in your message, such as “use two Opus agents”, or let the agent decide. Available: ${availableProviders.map(providerDisplayName).join(", ")}.${automaticLimitShown ? "" : ` Up to ${maxConcurrent} at once.`}`
                        : "Sign in to a provider in Models & accounts to use sub-agents."}
                    </p>
                  </>
                )}
              </div>
            )}
            {/* This conversation's own auto-compaction lives in Tools →
                Usage, next to "Compact context" (G5): this popover is only
                about sub-agents. */}
          </div>

          <div className="sa-activity">
            {showPending && <p className="sa-attention-note">{pendingDescription}</p>}
            {windowNote && <p className="sa-attention-note">{windowNote}</p>}
            <div className="sa-activity-head">
              <h3 className="sa-section-heading">This turn</h3>
              <span className="sa-counts" role="status">
                <span key={describeSubAgentActivity(listedCounts)} className="sa-flash">{describeSubAgentActivity(listedCounts)}</span>
              </span>
            </div>
            {statusUnknown && <p className="sa-worker-error" role="status">{unknownWithoutConversation
              ? "Status is unconfirmed. Claude Code agents run inside the parent task, so check its activity and use its Stop button if they need to stop. Open other sub-agent conversations when available."
              : "Status is unconfirmed. Open the sub-agent conversation to inspect its current work, or use Stop to request a confirmed cutoff before changing this setup."}</p>}
            {(pendingCounts.questions ?? 0) > 0 && <p className="sa-attention-note">To request a reply, send guidance in this parent conversation. Use Send now while it runs, or Queue next to wait for its next turn.</p>}
            {earlierWaiting && <p className="sa-attention-note">Sub-agents from earlier turns are still waiting. Find them in Tools → Sub-agents.</p>}
            {listedWorkers.length > 0 ? (
              <ul className="sa-worker-list">
                {listedWorkers.map((worker, index) => {
                  const active = isSubAgentWorkerActive(worker.status);
                  const acting = workerAction?.workerId === worker.id;
                  // Native rows say what each agent was asked to do and which
                  // model its provider actually reported, never the parent's.
                  const nativeModel = worker.kind === "native" ? nativeWorkerModel(worker) : null;
                  const assignment = worker.task?.trim() || worker.title;
                  const headline = assignment.split("\n").find((line) => line.trim())?.trim() ?? worker.title;
                  const identity = nativeModel
                    ? `${worker.provider ? providerDisplayName(worker.provider) : nativeName ?? "Same provider as this thread"} · ${nativeModel.text}`
                    : worker.detail;
                  const progress = worker.progress?.trim();
                  const result = worker.result?.trim();
                  const mail = worker.mail;
                  const openQuestions = mail ? mail.openQuestions : worker.pendingQuestions ?? 0;
                  const hasDetails = Boolean(worker.task?.trim() || progress || result || mail?.recent.length || mail?.dropped || worker.review === "accepted");
                  const detailsOpen = hasDetails && workerDetailsOpen === workerDetailsKey(worker);
                  const detailsId = `${workerDetailsIdBase}-${index}`;
                  const modelDetail = nativeModel && (nativeModel.confirmed || nativeModel.requested)
                    ? [
                      nativeModel.confirmed ? `${nativeModel.confirmed} · reported by the run` : "",
                      nativeModel.requested && nativeModel.requested !== nativeModel.confirmed ? `${nativeModel.requested} · requested` : "",
                    ].filter(Boolean).join("\n")
                    : "";
                  const canOpen = worker.canOpen !== false;
                  const canStop = worker.canStop !== false;
                  const awaitingReview = worker.review === "awaiting" && !active;
                  const rowState = [
                    awaitingReview ? "review-awaiting" : "",
                    worker.review === "accepted" ? "review-accepted" : "",
                    openQuestions ? "has-question" : "",
                    mail ? "has-mail" : "",
                  ].filter(Boolean).join(" ");
                  return (
                    <li key={worker.id} className={`sa-worker ${worker.status} ${rowState}`}>
                      {/* Finished work gets a green check; an open question keeps its orange dot. */}
                      {worker.status === "completed" && !openQuestions
                        ? <span className="sa-worker-orb sa-worker-done" aria-hidden="true"><Check size={12} strokeWidth={3.25} /></span>
                        : <span className="sa-worker-orb" aria-hidden="true" />}
                      <span className="sa-worker-copy">
                        <strong title={headline.length > 240 ? `${headline.slice(0, 240)}…` : headline}>{headline}</strong>
                        <small title={identity}>{subAgentWorkerLabel(worker)} · {identity}</small>
                        {openQuestions > 0 && mail?.latestQuestion && (
                          <small className="sa-worker-question" title={mail.latestQuestion.length > 400 ? `${mail.latestQuestion.slice(0, 400)}…` : mail.latestQuestion}>
                            Asks: {mail.latestQuestion}
                          </small>
                        )}
                      </span>
                      <span className="sa-worker-end">
                        {openQuestions > 0 && (
                          <span className="sa-worker-badge question" role="status" title={props.parentActive
                            ? "The parent can read this through its tools while it works."
                            : "The parent is not running. Send guidance in this parent conversation to ask it to reply; no turn starts automatically."}>
                            <MessageCircleQuestion size={12} aria-hidden="true" />
                            {openQuestions === 1 ? "Question" : `${openQuestions} questions`}
                          </span>
                        )}
                        {worker.pendingResult && !awaitingReview && (
                          <span className="sa-worker-badge" title="The parent has not collected this result yet">Result to collect</span>
                        )}
                        {(mail?.queuedForChild ?? 0) - (mail?.deliveringForChild ?? 0) > 0 && (
                          <span className="sa-worker-badge queued" title="Parent guidance not yet delivered to this sub-agent">
                            {mail!.queuedForChild - mail!.deliveringForChild} queued
                          </span>
                        )}
                        {(mail?.deliveringForChild ?? 0) > 0 && (
                          <span className="sa-worker-badge queued" title="Guidance delivery in progress; the provider has not confirmed it yet">
                            {mail!.deliveringForChild} delivering
                          </span>
                        )}
                        {(mail?.unreadUpdates ?? 0) > 0 && <span className="sa-worker-badge" title="Updates the parent has not read yet">{mail!.unreadUpdates} unread update{mail!.unreadUpdates === 1 ? "" : "s"}</span>}
                        {worker.review !== "accepted" && (mail?.deliveryIssues ?? 0) > 0 && <span className="sa-worker-badge delivery-issue" title="Retained guidance with failed or unconfirmed delivery; read Details before deciding whether to resend">{mail!.deliveryIssues} delivery issue{mail!.deliveryIssues === 1 ? "" : "s"}</span>}
                        {worker.provider && (
                          <span className="sa-worker-mark" aria-hidden="true"><ProviderLogo provider={worker.provider} size={12} /></span>
                        )}
                        {hasDetails && (
                          <button
                            type="button"
                            className="sa-worker-action"
                            aria-expanded={detailsOpen}
                            aria-controls={detailsOpen ? detailsId : undefined}
                            aria-label={`Details for ${headline.length > 80 ? `${headline.slice(0, 80)}…` : headline}`}
                            onClick={() => setWorkerDetailsOpen(detailsOpen ? null : workerDetailsKey(worker))}
                          >
                            Details
                          </button>
                        )}
                        {props.onOpenWorker && canOpen && (
                          <button
                            type="button"
                            className="sa-worker-action"
                            aria-label={`Open ${worker.title}`}
                            title="Open this sub-agent's own conversation"
                            disabled={Boolean(workerAction)}
                            onClick={() => void openWorker(worker)}
                          >
                            {acting && workerAction?.kind === "open"
                              ? <PixelWorkingMark size="sm" />
                              : <SquareArrowOutUpRight size={12} />}
                            Open
                          </button>
                        )}
                        {awaitingReview && props.onAcceptWorker && (
                          <button
                            type="button"
                            className="sa-worker-action accept"
                            aria-label={`Accept ${worker.title}`}
                            title="Sign off this sub-agent's work, cancel queued guidance and close unanswered questions. It may then be auto-archived."
                            disabled={Boolean(workerAction)}
                            onClick={() => void acceptWorker(worker)}
                          >
                            {acting && workerAction?.kind === "accept" ? <PixelWorkingMark size="sm" /> : <Check size={12} />}
                            Accept
                          </button>
                        )}
                        {active && props.onStopWorker && canStop && (
                          <button
                            type="button"
                            className="sa-worker-action stop"
                            aria-label={`Stop ${worker.title}`}
                            disabled={Boolean(workerAction)}
                            onClick={() => void stopWorker(worker)}
                          >
                            {acting && workerAction?.kind === "stop" ? <PixelWorkingMark size="sm" /> : <Square size={12} />}
                            Stop
                          </button>
                        )}
                      </span>

                      {detailsOpen && (
                        <div className="sa-worker-details" id={detailsId}>
                          {/* Provider-reported text only, already bounded upstream;
                              each block scrolls on its own instead of growing the panel. */}
                          <dl>
                            <div><dt>Assignment</dt><dd tabIndex={0}>{assignment}</dd></div>
                            {modelDetail && <div><dt>Model</dt><dd>{modelDetail}</dd></div>}
                            {progress && <div><dt>Latest progress</dt><dd tabIndex={0}>{progress}</dd></div>}
                            {result && <div><dt>Result</dt><dd tabIndex={0}>{result}</dd></div>}
                            {worker.review === "accepted" && (
                              <div><dt>Sign-off</dt><dd>{`Accepted by the ${worker.acceptedBy === "user" ? "user" : "parent agent"}${worker.acceptNote ? ` · ${worker.acceptNote}` : ""}`}</dd></div>
                            )}
                          </dl>
                          {mail && (mail.recent.length > 0 || mail.dropped > 0) && (
                            <ol className="sa-mail" aria-label="Messages between the parent and this sub-agent">
                              {mail.dropped > 0 && <li className="sa-mail-more">{mail.dropped} settled message{mail.dropped === 1 ? " was" : "s were"} trimmed from saved history</li>}
                              {mail.notShown > 0 && <li className="sa-mail-more">{mail.notShown} earlier settled message{mail.notShown === 1 ? "" : "s"} not shown here</li>}
                              {mail.recent.map((message) => (
                                <li key={message.id} className={`sa-mail-entry ${message.direction} ${message.state}`}>
                                  <span>
                                    {message.direction === "toParent"
                                      ? message.kind === "question" ? `Question ${message.id} to parent` : "Update to parent"
                                      : message.replyTo ? `Parent reply to ${message.replyTo}` : "Parent guidance"}
                                    <small>{mailStateLabel(message)}</small>
                                  </span>
                                  <p tabIndex={0}>{message.text}</p>
                                  {message.textTruncated && <small className="sa-mail-more">Message text was shortened when saved.</small>}
                                </li>
                              ))}
                            </ol>
                          )}
                          {!progress && !result && !mail?.recent.length && worker.kind === "native" && <p>The provider has reported no progress or result yet.</p>}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : !isChild ? (
              <p className="sa-empty">
                {native
                  ? `Agents appear here when ${nativeName ?? "the provider"} starts them.`
                  : "Sub-agents started this turn appear here."}
              </p>
            ) : null}
            {workerActionError && <p className="sa-worker-error" role="alert"><AlertTriangle size={12} /> {workerActionError}</p>}
          </div>

          <footer className="sa-footer">
            <button type="button" className="sa-advanced" onClick={() => { close(); props.onOpenSettings(); }}>
              <Settings2 size={12} aria-hidden="true" /> Sub-agent settings
            </button>
          </footer>
        </div>
      )}
    </div>
  );
});
