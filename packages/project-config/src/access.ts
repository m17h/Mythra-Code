// The access level a project's new threads start on (decisions/0018). `.mythra/project.json` travels
// with the repository, so whoever wrote the code wrote it too: on its own it may only narrow what
// agents do. A level above "Ask first" counts when the user chose it in Mythra, which keeps that
// choice in the personal layer in its own database.
import type { AccessLevel, AgentPreset, AgentSettingsLayer } from "@mythra/protocol";

const LADDER: readonly AccessLevel[] = ["readOnly", "ask", "autoEdit", "full"];
const rank = (level: AccessLevel) => LADDER.indexOf(level);
const looser = (level: AccessLevel) => rank(level) > rank("ask");

type Presets = readonly Pick<AgentPreset, "id" | "settings">[];
type Layer = Pick<AgentSettingsLayer, "access" | "preset">;

/** What a layer asks for: its own level, else its preset's. */
function asked(layer: Layer, presets: Presets): AccessLevel | undefined {
  return layer.access ?? presets.find((p) => p.id === layer.preset)?.settings.access;
}

export interface ProjectAccess {
  access: AccessLevel;
  /** The layer it came from; null: nobody chose one, so it's "Ask first". */
  from: "personal" | "project" | null;
  /** What the repository's file asks for and doesn't get. */
  refused?: AccessLevel;
}

/**
 * The user's own level wins. Without one, the file (or the preset it names) can only narrow what the
 * user's own preset gives, or "Ask first".
 */
export function projectAccess(file: Layer, personal: Layer, presets: Presets): ProjectAccess {
  // The user's own preset replaces the file's.
  const wanted = asked(personal.preset ? { access: file.access } : file, presets);
  if (personal.access) {
    // Chosen for everyone and kept for this user: it's the project's level.
    return { access: personal.access, from: personal.access === wanted ? "project" : "personal" };
  }
  const own = asked(personal, presets);
  const limit = own ?? "ask";
  if (wanted && rank(wanted) <= rank(limit)) return { access: wanted, from: "project" };
  return {
    access: limit,
    from: own ? "personal" : null,
    ...(wanted && looser(wanted) ? { refused: wanted } : {}),
  };
}

/**
 * The user's own level after they changed the project's file in Mythra. Choosing an access level (or
 * a preset that brings one) there is their choice too: a loose one is kept for them, and a strict one
 * drops the loose one they had. Any other change leaves theirs alone, so it never accepts a level the
 * file already asked for. Their own stricter level, or their own preset, isn't touched.
 */
export function ownAccessAfter(
  patch: Readonly<Record<string, unknown>>,
  file: Layer,
  personal: Layer,
  presets: Presets,
): AccessLevel | undefined {
  const chose = "access" in patch || ("preset" in patch && file.access === undefined);
  const own = personal.access;
  if (!chose || (own ? !looser(own) : personal.preset !== undefined)) return own;
  const picked = asked(file, presets) ?? "ask";
  return looser(picked) ? picked : undefined;
}
