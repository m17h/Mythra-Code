// What a follow-up says, in plain words, from exactly what the engine reports: its condition,
// status and delivery. Nothing here reads a clock to decide a state (a follow-up "after a delay"
// shows its due time; the engine fires it). A criterion's words are in ../done-when/model.ts.
import type { EntityOf } from "@mythra/client";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

export type FollowUp = EntityOf<"followUp">;

/** "10:47", local time. */
export function clock(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** When it reports back: "when it finishes", "when its checks pass", "at 11:20". */
export function followUpCondition(f: FollowUp): string {
  switch (f.when) {
    case "finished":
      return "when it finishes";
    case "checksPassed":
      return "when its checks pass";
    case "afterDelay":
      return f.dueAt ? `at ${clock(f.dueAt)}` : "after a delay";
    default:
      return "when its condition is met";
  }
}

export interface FollowUpState {
  glyph: GlyphKind;
  /** Read out with the glyph. */
  label: string;
  /** Follows the watched thread's title: "reports back when it finishes". */
  text: string;
  /** Still cancellable: waiting, or fired with its wake not out yet (followups.md FU6). */
  open: boolean;
}

/** A follow-up's state, in words. */
export function followUpState(f: FollowUp): FollowUpState {
  switch (f.status) {
    case "waiting":
      return {
        glyph: "queued",
        label: "Waiting",
        text: `reports back ${followUpCondition(f)}`,
        open: true,
      };
    case "fired":
      if (f.firedLate && (f.delivery === "pending" || f.delivery === "none")) {
        return {
          glyph: "queued",
          label: "Held",
          text: "finished while Mythra was closed; its result is held for you",
          open: true,
        };
      }
      return {
        glyph: "working",
        label: "Reporting back",
        text: `is reporting back${f.firedAt ? ` (${clock(f.firedAt)})` : ""}`,
        open: f.delivery === "pending" || f.delivery === "none",
      };
    case "done":
      return f.delivery === "disposed"
        ? { glyph: "stopped", label: "Dismissed", text: "reported back; dismissed", open: false }
        : {
            glyph: "done",
            label: "Reported back",
            text: `reported back${f.firedAt ? ` at ${clock(f.firedAt)}` : ""}`,
            open: false,
          };
    case "cancelled":
      return {
        glyph: "stopped",
        label: "Cancelled",
        text: f.cancelledBy === "agent" ? "cancelled by the agent" : "cancelled",
        open: false,
      };
    default:
      return {
        glyph: "unverified",
        label: "Unknown",
        text: "in a state this version can't show",
        open: false,
      };
  }
}
