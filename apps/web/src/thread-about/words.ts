// What a follow-up and a Done-when criterion say, in plain words, from exactly what the engine
// reports: a follow-up's condition, status and delivery; a criterion's latest evaluation for this
// thread. Nothing here reads a clock to decide a state (a follow-up "after a delay" shows its due
// time; the engine fires it).
import type { EntityOf } from "@mythra/client";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

export type FollowUp = EntityOf<"followUp">;
export type Criterion = EntityOf<"criterion">;
export type Evaluation = EntityOf<"criterionEvaluation">;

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

export interface CriterionState {
  glyph: GlyphKind;
  label: string;
  /** The line under it: how it was proven, or what would prove it. */
  detail: string;
  /** A pass on the current tree: counts toward "n of m met". */
  met: boolean;
  stale: boolean;
}

const KIND_HINT: Record<string, string> = {
  command: "A command: it passes when the command exits 0",
  statement: "A statement: a test or your sign-off proves it",
  manual: "A manual check: your sign-off proves it",
};

/** The evaluation that counts for `thread`: its latest at the criterion's current version. */
export function latestEvaluation(
  c: Criterion,
  evaluations: readonly Evaluation[],
  threadId: string,
): Evaluation | undefined {
  let best: Evaluation | undefined;
  for (const e of evaluations) {
    if (e.criterionId !== c.id || e.threadId !== threadId) continue;
    if (e.criterionVersion !== c.version) continue;
    if (!best || e.at > best.at) best = e;
  }
  return best;
}

/** A criterion's state. An override never shows as a pass (M4.2), and a stale pass says so. */
export function criterionState(c: Criterion, e: Evaluation | undefined): CriterionState {
  const stale = e?.freshness.state === "stale";
  const at = e ? clock(e.at) : "";
  const was = stale ? ", before the files changed" : "";
  switch (e?.status) {
    case "passed":
      return {
        glyph: stale ? "unverified" : "passed",
        label: stale ? "Passed on an older tree" : "Passed",
        detail: `Passed ${at}${was}`,
        met: !stale,
        stale,
      };
    case "signedOff":
      return {
        glyph: stale ? "unverified" : "passed",
        label: stale ? "Signed off on an older tree" : "Signed off",
        detail: `Signed off ${at}${was}`,
        met: !stale,
        stale,
      };
    case "failed":
      return { glyph: "failed", label: "Failed", detail: `Failed ${at}${was}`, met: false, stale };
    case "overridden":
      return {
        glyph: "unverified",
        label: "Overridden",
        detail: `Overridden ${at}: not a pass`,
        met: false,
        stale,
      };
    case "claimed":
      return {
        glyph: "unverified",
        label: "Claimed by the agent",
        detail: "The agent says it's done; nothing has proven it",
        met: false,
        stale,
      };
    default:
      return {
        glyph: "unverified",
        label: "Not proven yet",
        detail: KIND_HINT[c.kind] ?? "Not proven yet",
        met: false,
        stale: false,
      };
  }
}
