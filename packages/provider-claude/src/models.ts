// The model catalog: what Claude Code lists, plus released models an older version runs but doesn't list.
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderModel } from "@mythra/provider-kit";
import { compareVersions } from "./version.ts";

interface Release {
  id: string;
  label: string;
  efforts: readonly string[];
  /** The first Claude Code that lists it. From there on the list is Claude Code's alone. */
  listedFrom: string;
}

const EVERY_EFFORT = ["low", "medium", "high", "xhigh", "max"];

/**
 * Models released since the minimum version. Claude Code lists only those its own version knows, but
 * sends any id it's given, and the API decides: 2.1.346 runs Opus 5.6 and lists 5.5.
 * quirk: CLAUDE-085
 */
const RELEASES: readonly Release[] = [
  { id: "claude-opus-5-6", label: "Opus 5.6", efforts: EVERY_EFFORT, listedFrom: "2.1.354" },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6", efforts: EVERY_EFFORT, listedFrom: "2.1.354" },
];

/** Whether this id is one Mythra may have added to the list itself. */
export const isReleasedId = (model: string): boolean => RELEASES.some((r) => r.id === model);

const familyOf = (id: string | undefined) => /^claude-([a-z]+)-\d/.exec(id ?? "")?.[1];

/** An Opus model's version, [5, 6] for "claude-opus-5-6"; a release date after it isn't part of it. */
function opusVersion(m: ProviderModel): [number, number] | undefined {
  const [, major, minor] =
    /^claude-opus-(\d{1,2})(?!\d)(?:-(\d{1,2})(?!\d))?/.exec(m.pricingKey ?? m.id) ?? [];
  return major ? [Number(major), Number(minor ?? 0)] : undefined;
}

/**
 * What a new thread starts on when the user chose nothing: the newest Opus here, listed by Claude Code
 * or added from `RELEASES`. Two rows of it: Claude Code's own default, else the first. Without any
 * Opus (an organization can turn it off), Claude Code's own default.
 */
function defaultOf(models: readonly ProviderModel[], own: string | undefined) {
  const isOwn = (m: ProviderModel) => !!own && (m.id === own || m.pricingKey === own);
  let best: { m: ProviderModel; at: [number, number] } | undefined;
  for (const m of models) {
    const at = opusVersion(m);
    if (!at) continue;
    const d = best ? at[0] - best.at[0] || at[1] - best.at[1] : 1;
    if (!best || d > 0 || (d === 0 && isOwn(m) && !isOwn(best.m))) best = { m, at };
  }
  return best?.m ?? models.find(isOwn);
}

/**
 * A row's name. On an API key Claude Code calls its aliases just "Opus", so the version comes from the
 * model the alias stands for: "claude-opus-5-6" is "Opus 5.6".
 * quirk: CLAUDE-085
 */
function labelOf(m: ModelInfo): string {
  const label = m.displayName || m.value;
  const [, family, version] =
    /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)(?!\d)/.exec(m.resolvedModel ?? "") ?? [];
  if (!version || label.toLowerCase() !== family) return label;
  return `${label} ${version.replace("-", ".")}`;
}

/**
 * The catalog Mythra shows: the CLI's own rows, minus its "default" alias row, then what `version`
 * runs but is too old to list, each after the first of its family and marked `unlisted`. The default
 * is the newest Opus of them all (decisions/0019, G5), whatever Claude Code's own is.
 */
export function toProviderModels(models: readonly ModelInfo[], version: string): ProviderModel[] {
  const target = models.find((m) => m.value === "default")?.resolvedModel;
  const out: ProviderModel[] = [];
  for (const m of models) {
    if (!m.value || m.value === "default") continue;
    out.push({
      id: m.value,
      label: labelOf(m),
      ...(m.supportedEffortLevels?.length ? { efforts: [...m.supportedEffortLevels] } : {}),
      ...(m.resolvedModel ? { pricingKey: m.resolvedModel } : {}),
    });
  }
  // No list at all is a failed read, not an old one.
  if (out.length === 0) return out;
  for (const r of RELEASES) {
    if (compareVersions(version, r.listedFrom) >= 0) continue;
    if (out.some((o) => o.id === r.id || o.pricingKey === r.id)) continue;
    const at = out.findIndex((o) => familyOf(o.pricingKey ?? o.id) === familyOf(r.id));
    out.splice(at < 0 ? out.length : at + 1, 0, {
      id: r.id,
      label: r.label,
      efforts: [...r.efforts],
      pricingKey: r.id,
      unlisted: true,
    });
  }
  const standard = defaultOf(out, target);
  if (standard) standard.default = true;
  return out;
}
