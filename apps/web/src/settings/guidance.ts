// The sub-agent guidance draft (M3.24) as one pure reducer: what's typed, what the engine holds, and
// whether a save is in flight. The text box is the user's: an engine update never replaces text they
// haven't saved, and a failed save keeps it. Nothing is retried on its own; a new edit or "Try
// again" sends it.
import { SUBAGENT_GUIDANCE_MAX } from "@mythra/protocol";

export const GUIDANCE_MAX = SUBAGENT_GUIDANCE_MAX;

export interface GuidanceState {
  draft: string;
  /** The engine's text the draft was last in step with. */
  base: string;
  status: "idle" | "saving" | "failed";
  /** The text the save in flight carries. */
  sending?: string;
  error?: string;
}

export type GuidanceEvent =
  | { type: "engine"; value: string }
  | { type: "edit"; text: string }
  | { type: "saveStart" }
  | { type: "saveOk"; text: string }
  | { type: "saveFailed"; error: string };

export function initialGuidance(engine: string): GuidanceState {
  return { draft: engine, base: engine, status: "idle" };
}

export const isDirty = (s: GuidanceState) => s.draft !== s.base;
export const overLimit = (text: string) => Math.max(0, text.length - GUIDANCE_MAX);

/** Whether a save may go now: changed, within the limit, and nothing in flight. */
export function canSave(s: GuidanceState): boolean {
  return isDirty(s) && s.status !== "saving" && overLimit(s.draft) === 0;
}

export function guidanceReducer(s: GuidanceState, e: GuidanceEvent): GuidanceState {
  switch (e.type) {
    case "engine":
      // Unsaved text stays; the engine's value only fills a box that's in step with it.
      if (!isDirty(s) && s.status !== "saving") return { ...s, draft: e.value, base: e.value };
      if (e.value === s.draft) return { ...s, base: e.value };
      return s;
    case "edit": {
      const { error: _drop, ...rest } = s;
      return { ...rest, draft: e.text, status: s.status === "saving" ? "saving" : "idle" };
    }
    case "saveStart":
      if (!canSave(s)) return s;
      return { ...s, status: "saving", sending: s.draft };
    case "saveOk": {
      const { sending: _s, error: _e, ...rest } = s;
      return { ...rest, base: e.text, status: "idle" };
    }
    case "saveFailed": {
      const { sending: _s, ...rest } = s;
      return { ...rest, status: "failed", error: e.error };
    }
  }
}
