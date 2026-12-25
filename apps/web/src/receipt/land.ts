// Land on a kept attempt's Receipt (product.md §2.10, decisions/0010): one Land button, two
// choices, and what the engine reports while and after it runs (`Thread.land`). Every input is
// something the engine reported (the thread, its Land, the preview) or the one command this window
// has in flight; nothing is inferred from a timer. An open pull request is looked at again when
// Morgan returns to the thread or asks (`land.refresh`), never polled.
import type { CallResult, EntityOf } from "@mythra/client";
import type { LandMine, LandMode } from "@mythra/protocol";
import { nameOf } from "../plan/names.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

type Thread = EntityOf<"thread">;
export type Land = NonNullable<Thread["land"]>;
export type LandPreview = CallResult<"land.preview">;
export type { LandMine, LandMode };

const RUNNING: ReadonlySet<Land["state"]> = new Set(["checking", "landing"]);

export const landRunning = (land: Land | undefined): boolean =>
  land !== undefined && RUNNING.has(land.state);

export type LandButton =
  | { phase: "hidden" }
  | { phase: "available" }
  /** A Land runs (the engine says so), or this window's start is in flight: no second one. */
  | { phase: "running" }
  | { phase: "blocked"; reason: string };

/** The Land button: offered on a kept attempt until that commit landed or its pull request opened. */
export function landButton(o: {
  thread: Pick<Thread, "review" | "state" | "activeTurnId" | "keptCommit" | "land">;
  /** The engine serves Land (hello's capabilities). */
  supported: boolean;
  /** The engine accepts host commands from this window right now. */
  canCall: boolean;
  /** This window's `land.start` is in flight. */
  starting: boolean;
}): LandButton {
  const t = o.thread;
  if (!o.supported || t.review !== "kept") return { phase: "hidden" };
  const l = t.land;
  const same = l !== undefined && (l.source === t.keptCommit || l.commit === t.keptCommit);
  if (same && (l.state === "landed" || l.state === "prOpen")) return { phase: "hidden" };
  // Merged on GitHub already: what's left is to finish it here (Look again), never to land it twice.
  if (same && mergedUnfinished(l)) return { phase: "hidden" };
  if (o.starting || landRunning(l)) return { phase: "running" };
  if (t.state !== "open") return { phase: "blocked", reason: "This attempt isn't open" };
  if (t.activeTurnId) return { phase: "blocked", reason: "The agent is working in this attempt" };
  if (!o.canCall) return { phase: "blocked", reason: "Waiting for the engine" };
  return { phase: "available" };
}

/** GitHub merged the pull request, but updating the branch here or the cleanup stopped. */
const mergedUnfinished = (l: Land): boolean =>
  l.pr?.state === "merged" && l.state !== "landed" && !landRunning(l);

/**
 * Whether looking again can do more: an open pull request, a merged one that wasn't finished here,
 * or a push or pull request Mythra couldn't confirm.
 */
export function needsLook(land: Land | undefined): boolean {
  if (!land || landRunning(land)) return false;
  if (land.state === "prOpen" || mergedUnfinished(land)) return true;
  // An earlier Land's, still open while this one didn't get to it.
  if (land.mode === "pr" && land.pr?.state === "open") return true;
  const push = land.push?.state;
  const pr = land.pr?.state;
  return push === "unknown" || push === "intent" || pr === "intent" || pr === "unknown";
}

/** The choice the dialog starts on: the first one that can run, merge first. */
export function firstChoice(p: Pick<LandPreview, "merge" | "pr">): LandMode | null {
  if (p.merge.available) return "merge";
  if (p.pr.available) return "pr";
  return null;
}

/** Why the chosen way can't start now, in words, or null. */
export function startBlocked(p: LandPreview, mode: LandMode | null): string | null {
  if (p.blocked) return p.blocked;
  if (!mode) return p.merge.reason ?? p.pr.reason ?? "Neither way can run now";
  const choice = mode === "merge" ? p.merge : p.pr;
  if (!choice.available) return choice.reason ?? "Not available now";
  if (mode === "merge" && p.conflicts.length > 0) return "It would stop on a conflict";
  return null;
}

export const startLabel = (mode: LandMode | null, p: LandPreview | null): string =>
  mode === "pr" ? "Push and open pull request" : p?.target ? `Merge into ${p.target}` : "Merge";

/**
 * What landing does for the plan item the attempt was sent from. Only a merge can tick it, and only
 * when nothing about the item needs a look first; otherwise it says what to do once it landed.
 */
export function planTickLine(
  t: NonNullable<LandPreview["planTick"]>,
  mode: LandMode | null,
): { offered: boolean; text: string } {
  const name = t.item ? nameOf(t.item) : "its plan item";
  if (t.state === "ticked") {
    const which = t.item ? name : "The plan item";
    return { offered: false, text: `${which} is ticked already in ${t.path}.` };
  }
  if (mode === "pr") {
    return {
      offered: false,
      text: `Once the pull request is merged here, you can tick ${name} in ${t.path}.`,
    };
  }
  if (t.state === "ready")
    return { offered: true, text: `Tick ${name} in ${t.path} once it lands` };
  return {
    offered: false,
    text: `Landing won't tick ${name} in ${t.path}: ${t.reasons.join(" ")}`,
  };
}

type OwnChanges = NonNullable<LandPreview["mine"]>;
type OwnFile = OwnChanges["files"][number];

const OWN_KINDS: Record<string, string> = {
  deleted: "deleted",
  untracked: "new, not in Git yet",
  ignored: "ignored by Git",
};

/** What kind of uncommitted change a file has. */
export const ownKind = (f: OwnFile): string => OWN_KINDS[f.kind] ?? "edited";

/** What happens to the changes a merge doesn't touch; null without any. */
export function othersLine(m: OwnChanges): string | null {
  const { count, paths } = m.others;
  if (count === 0) return null;
  const shown = paths.slice(0, 3).join(", ");
  const more = count > 3 ? ` and ${count - 3} more` : "";
  const which = m.files.length > 0 ? "other uncommitted changes" : "uncommitted changes";
  return `Your ${which} (${shown}${more}) aren't touched and stay as they are.`;
}

/** The commit message the user starts from. */
export const ownMessage = (files: readonly OwnFile[]): string => {
  const name = files[0]?.path.split("/").at(-1) ?? "files";
  const more = files.length > 1 ? ` and ${files.length - 1} more` : "";
  return `My changes to ${name}${more}`;
};

const short = (oid: string | undefined) => (oid ? oid.slice(0, 7) : "");
const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

function stepWords(l: Land): string {
  switch (l.step) {
    case "merge":
      return `Merging into ${l.target}`;
    case "push":
      return `Pushing to ${l.push?.remote ?? "the remote"}`;
    case "pullRequest":
      return "Opening the pull request";
    case "baseUpdate":
      return `Updating ${l.target}`;
    case "cleanup":
      return "Cleaning up the worktree";
    default:
      return "Landing";
  }
}

/** The pull request an earlier Land left open, while this one says something else; or null. */
export const openStill = (l: Land): string | null =>
  l.pr?.state === "open" && l.state !== "prOpen" && !landRunning(l)
    ? `Pull request${l.pr.number ? ` #${l.pr.number}` : ""} is still open on GitHub.`
    : null;

/** One line for the Receipt: a glyph, its spoken word, and what happened in plain words. */
export function landLine(l: Land): { glyph: GlyphKind; word: string; text: string } {
  const pr = l.pr?.number ? `Pull request #${l.pr.number}` : "The pull request";
  if (mergedUnfinished(l)) {
    const why = (l.error ?? "the engine stopped").replace(/\.$/, "");
    return {
      glyph: "stopped",
      word: "Not finished",
      text: `${pr} was merged on GitHub, but finishing here stopped: ${why}. Look again to update ${l.target} and clean up.`,
    };
  }
  switch (l.state) {
    case "checking":
      return {
        glyph: "working",
        word: "Checking",
        text: `Running the checks on what would land${l.mode === "merge" ? ` in ${l.target}` : ""}`,
      };
    case "landing":
      return { glyph: "working", word: "Landing", text: stepWords(l) };
    case "prOpen":
      if (l.pr?.merge) {
        return l.pr.merge.state === "intent"
          ? {
              glyph: "working",
              word: "Merging",
              text: `Asking GitHub to merge ${pr.replace("Pull", "pull")}`,
            }
          : {
              glyph: "queued",
              word: "Not sure",
              text: `GitHub didn't say whether it merged ${pr.replace("Pull", "pull")}. Check it again before you merge it.`,
            };
      }
      return {
        glyph: "queued",
        word: "Waiting for the merge",
        text: `${pr} is open on ${l.pr?.repo ?? "GitHub"}. Once it's merged, ${l.target} updates here.`,
      };
    case "landed":
      if (l.mode === "pr") {
        const update = l.baseUpdate?.detail ? ` ${l.baseUpdate.detail}` : "";
        return { glyph: "passed", word: "Landed", text: `${pr} was merged.${update}` };
      }
      return {
        glyph: "passed",
        word: "Landed",
        text: `Landed in ${l.target} as ${short(l.commit)}.`,
      };
    case "conflict": {
      const n = l.conflicts?.length ?? 0;
      const into = l.mode === "merge" ? l.target : `${l.target}'s remote branch`;
      return {
        glyph: "failed",
        word: "Conflict",
        text: `Not landed: ${into} and this attempt both change ${files(n)}. ${l.mineCommit ? `Your changes are committed as ${short(l.mineCommit.commit)}, and nothing was merged.` : "Nothing was changed."}`,
      };
    }
    case "checksFailed": {
      const failed = l.checks?.failed ?? [];
      const names = failed.length > 0 ? failed.join(", ") : "A check";
      return { glyph: "failed", word: "Checks failed", text: `Not landed: ${names} didn't pass.` };
    }
    case "prClosed":
      return { glyph: "stopped", word: "Closed", text: `${pr} was closed without merging.` };
    case "interrupted":
      return {
        glyph: "stopped",
        word: "Interrupted",
        text:
          l.error ??
          "Land was interrupted when the engine stopped. Check the attempt, then Land again.",
      };
    default:
      return {
        glyph: "failed",
        word: "Stopped",
        text: `Land stopped: ${l.error ?? "no reason given"}`,
      };
  }
}

/** What "Hand to the agent" sends: the conflict, in the thread, for its agent to resolve. */
export function conflictBrief(l: Land, branch: string): string {
  const paths = (l.conflicts ?? []).map((p) => `- ${p}`).join("\n");
  const from =
    l.mode === "merge" ? l.target : `the latest ${l.target} from its remote (fetch it first)`;
  return [
    `Landing this attempt stopped on a conflict. ${l.target} and ${branch || "this branch"} both change:`,
    paths,
    "",
    `Merge ${from} into this branch and resolve the conflicts so both changes still work. Run the checks. Don't push. Tell me when it's ready to land again.`,
  ].join("\n");
}

/** The retention inventory as two short lists of "what · where or why". */
export function inventoryLines(l: Land): { removed: string[]; kept: string[] } {
  const line = (e: { label: string; detail: string; bytes?: number | undefined }) => {
    const what = e.bytes ? `${e.label} (${size(e.bytes)})` : e.label;
    return e.detail ? `${what}: ${e.detail}` : what;
  };
  return {
    removed: (l.inventory?.removed ?? []).map(line),
    kept: (l.inventory?.kept ?? []).map(line),
  };
}

/** "940 B", "12 KB", "3.4 MB", "1.2 GB". */
function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}
