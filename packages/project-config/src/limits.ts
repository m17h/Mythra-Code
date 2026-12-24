// The sub-agent and follow-up limits that apply in a project (decisions/0018). They follow the same
// rule as access (access.ts): the repository's file can only make a limit stricter; a looser one
// counts when the user chose it in Mythra, which keeps that choice in the personal layer.
import type { AgentPreset, AgentSettingsLayer, DelegationTarget } from "@mythra/protocol";

type Layer = Pick<AgentSettingsLayer, "subagents" | "followUps" | "preset">;
type Presets = readonly Pick<AgentPreset, "id" | "settings">[];
type Section = "subagents" | "followUps";
/** A limit's value: a count, a switch, the paid-launch mode or the allowed targets; none: no limit. */
type Value = number | boolean | string | readonly DelegationTarget[] | undefined;
export type Limits = Pick<AgentSettingsLayer, Section>;

const lower = (a: Value, b: Value): Value => Math.min(a as number, b as number);
const lowerIfAny = (a: Value, b: Value): Value =>
  a === undefined ? b : b === undefined ? a : lower(a, b);
const both = (a: Value, b: Value): Value => a === true && b === true;
const confirmed = (a: Value, b: Value): Value =>
  a === "confirm" || b === "confirm" ? "confirm" : "notify";

/** The targets both allow. A target without a model means every model of its provider. */
function common(a: Value, b: Value): Value {
  if (a === "any") return b;
  if (b === "any") return a;
  const others = b as readonly DelegationTarget[];
  return (a as readonly DelegationTarget[]).flatMap((t) => {
    const same = others.filter((o) => o.provider === t.provider);
    if (same.some((o) => o.model === undefined || o.model === t.model)) return [t];
    return t.model === undefined ? same : [];
  });
}

/** Every limit, and the stricter of two values. When a follow-up wakes its agent isn't a limit. */
const LIMITS: readonly [Section, string, (a: Value, b: Value) => Value][] = [
  ["subagents", "maxDepth", lower],
  ["subagents", "maxActiveChildren", lowerIfAny],
  ["subagents", "maxLaunchesPerRun", lower],
  ["subagents", "allowedTargets", common],
  ["subagents", "paidLaunch", confirmed],
  ["followUps", "agentsMayLaunch", both],
  ["followUps", "maxPending", lower],
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function valueIn(layer: Limits | undefined, section: Section, key: string): Value | undefined {
  return (layer?.[section] as Record<string, Value | undefined> | undefined)?.[key];
}

/** What a layer asks for: its own value, else its preset's. */
function asked(layer: Layer, presets: Presets, section: Section, key: string): Value | undefined {
  const preset = presets.find((p) => p.id === layer.preset)?.settings;
  return valueIn(layer, section, key) ?? valueIn(preset, section, key);
}

function put(into: Limits, section: Section, key: string, value: Value): void {
  into[section] = { ...into[section], [key]: value };
}

export interface ResolvedLimit {
  section: Section;
  key: string;
  value: Value;
  /** The layer it came from, itself or through its preset; null: Mythra's default. */
  from: "personal" | "project" | null;
}

/**
 * The user's own value wins. Without one, the file (or the preset it names) can only narrow what the
 * user's own preset gives, or Mythra's default. `refused` is what the file asks for beyond that.
 */
export function projectLimits(
  file: Layer,
  personal: Layer,
  presets: Presets,
  defaults: Limits,
): { limits: ResolvedLimit[]; refused?: Limits } {
  // The user's own preset replaces the file's.
  const project = personal.preset ? { ...file, preset: undefined } : file;
  const refused: Limits = {};
  const limits = LIMITS.map(([section, key, stricter]): ResolvedLimit => {
    const at = { section, key };
    const builtin = valueIn(defaults, section, key) as Value;
    const wanted = asked(project as Layer, presets, section, key);
    const own = valueIn(personal, section, key);
    if (own !== undefined) {
      // Chosen for everyone and kept for this user: it's the project's limit.
      return { ...at, value: own, from: same(own, wanted) ? "project" : "personal" };
    }
    const ofPreset = asked(personal, presets, section, key);
    const limit = ofPreset ?? builtin;
    if (wanted !== undefined) {
      const value = stricter(wanted, limit);
      if (same(value, wanted)) return { ...at, value, from: "project" };
      // Nobody gets more than one level (decisions/0008), so asking for more isn't worth a word.
      const ask = key === "maxDepth" ? stricter(wanted, builtin) : wanted;
      if (!same(ask, limit)) put(refused, section, key, ask);
      // Targets can overlap in part: then the file narrowed them.
      if (!same(value, limit)) return { ...at, value, from: "project" };
    }
    return { ...at, value: limit, from: ofPreset === undefined ? null : "personal" };
  });
  return { limits, ...(Object.keys(refused).length ? { refused } : {}) };
}

/**
 * The user's own limits after they changed the project's file in Mythra, by `ownAccessAfter`'s rule
 * (access.ts): a limit they loosened there is kept for them, a stricter one drops the loose one they
 * had, and anything the change didn't touch stays as it was.
 */
export function ownLimitsAfter(
  patch: Readonly<Record<string, unknown>>,
  file: Layer,
  personal: Layer,
  presets: Presets,
  defaults: Limits,
): Limits {
  const out: Limits = {
    ...(personal.subagents ? { subagents: { ...personal.subagents } } : {}),
    ...(personal.followUps ? { followUps: { ...personal.followUps } } : {}),
  };
  for (const [section, key, stricter] of LIMITS) {
    const change = patch[section];
    const chose =
      change === null ||
      (typeof change === "object" && key in change) ||
      ("preset" in patch && valueIn(file, section, key) === undefined);
    if (!chose) continue;
    const builtin = valueIn(defaults, section, key) as Value;
    const looser = (v: Value) => !same(stricter(v, builtin), v);
    const own = valueIn(personal, section, key);
    if (own === undefined ? personal.preset !== undefined : !looser(own)) continue;
    const picked = asked(file, presets, section, key) ?? builtin;
    if (looser(picked)) put(out, section, key, picked);
    else if (own !== undefined) {
      const { [key]: _gone, ...rest } = out[section] as Record<string, Value>;
      if (Object.keys(rest).length) out[section] = rest;
      else delete out[section];
    }
  }
  return out;
}
