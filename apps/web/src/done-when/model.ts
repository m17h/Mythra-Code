// Where a Done-when criterion stands on one attempt, in words (protocol.md §5.4). Which verdict
// counts and whether it's met are the engine's own rules (`verdictOf`, `isMet`); nothing here
// decides a pass. An accepted failure stays a failure, an agent's claim proves nothing, and a
// verdict from before the files or the criterion changed says what it was and why it no longer
// counts.
import type { EntityOf } from "@mythra/client";
import { isMet, verdictOf } from "@mythra/protocol";
import { duration } from "../receipt/words.ts";
import { clock } from "../thread-about/words.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

export type Criterion = EntityOf<"criterion">;
export type Verdict = EntityOf<"criterionEvaluation">;
export type CheckRun = EntityOf<"checkRun">;
export type CheckDef = EntityOf<"checkDefinition">;
type Freshness = Verdict["freshness"];

export interface Standing {
  criterion: Criterion;
  /** The verdict that counts, or null without one. */
  verdict: Verdict | null;
  /** `isMet`: the only "done". */
  met: boolean;
  glyph: GlyphKind;
  /** The glyph, read out. */
  label: string;
  /** How it was shown, or why it isn't: "passed 10:44 · 4.1 s". Empty when there's nothing to add. */
  how: string;
  /** The files are still being read (or can't be), so the verdict is drawn as a ghost. */
  reading: boolean;
  /** Its check is queued or running now. */
  live: boolean;
}

/** What the client holds about one attempt. */
export interface Evidence {
  threadId: string;
  verdicts: readonly Verdict[];
  runs: readonly CheckRun[];
  defs: ReadonlyMap<string, CheckDef>;
  /** Now, for "10:44" against "Dec 19, 10:44". */
  now: Date;
}

const LIVE: ReadonlySet<string> = new Set(["queued", "preparing", "running", "verifying"]);
export const isLive = (run: Pick<CheckRun, "status"> | undefined): boolean =>
  !!run && LIVE.has(run.status);

/** The strongest reason first: the first one that applies is the one shown. */
const BEFORE: readonly (readonly [string, string])[] = [
  ["criterionChanged", "before you edited this"],
  ["definitionChanged", "before its check changed"],
  ["baseChanged", "before the base changed"],
  ["treeChanged", "before the files changed"],
];

/** Why old evidence no longer counts: "before the files changed". Empty unless it's stale. */
export function staleWords(f: Freshness | undefined): string {
  if (f?.state !== "stale") return "";
  const why = f.reasons as readonly string[];
  return BEFORE.find(([r]) => why.includes(r))?.[1] ?? "before something changed";
}

/** "10:44" today, "Dec 19, 10:44" otherwise. */
export function when(iso: string | undefined, now: Date): string {
  const time = clock(iso);
  if (!iso || !time) return "";
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

/** What a verdict says by itself: "passed 10:44 · 4.1 s", "accepted 10:44: a known failure". */
export function verdictWords(v: Verdict, runs: readonly CheckRun[], now: Date): string {
  const at = when(v.at, now);
  const { evidence } = v;
  const run =
    evidence.kind === "checkRun" ? runs.find((r) => r.id === evidence.checkRunId) : undefined;
  switch (v.status) {
    case "passed": {
      const took = duration(run?.durationMs);
      return took ? `passed ${at} · ${took}` : `passed ${at}`;
    }
    case "failed":
      return `failed ${at}${run?.exitCode === undefined ? "" : ` · exit ${run.exitCode}`}`;
    case "signedOff":
      return `signed off ${at}`;
    case "overridden": {
      const why = evidence.kind === "override" ? `: ${evidence.reason}` : "";
      return `accepted ${at}${why}`;
    }
    case "claimed":
      return "the agent says it's done";
    default:
      return `judged ${at}`;
  }
}

const GLYPH: Partial<Record<Verdict["status"], GlyphKind>> = {
  passed: "passed",
  signedOff: "passed",
  failed: "failed",
  overridden: "accepted",
};
const LABEL: Partial<Record<Verdict["status"], string>> = {
  passed: "Passed",
  signedOff: "Signed off",
  failed: "Failed",
  overridden: "Failed, accepted by you",
  claimed: "Not proven: the agent says it's done",
};

/** A verdict's own mark, whatever it's worth now (its row in the history, a ghost while reading). */
export const verdictGlyph = (v: Verdict): GlyphKind => GLYPH[v.status] ?? "unverified";
export const verdictLabel = (v: Verdict): string => LABEL[v.status] ?? "Not proven yet";

/** Where one criterion stands on the attempt. */
export function standingOf(criterion: Criterion, e: Evidence): Standing {
  const verdict = verdictOf(criterion, e.verdicts, e.threadId);
  const met = isMet(criterion, verdict);
  const base = { criterion, verdict, met, reading: false, live: false };
  const { live, last } = runsOf(criterion, e);
  if (live) {
    const queued = live.status === "queued";
    const word = queued ? "queued" : "running";
    const label = queued ? "Its check is queued" : "Its check is running";
    // `met` stays the engine's answer: a verdict that counts does so until the new one is in.
    return { ...base, glyph: queued ? "queued" : "working", label, how: word, live: true };
  }
  if (verdict) {
    const said = verdictWords(verdict, e.runs, e.now);
    const same = verdict.criterionVersion === criterion.version;
    if (same && verdict.freshness.state === "current") {
      const how = verdict.status === "overridden" ? `failed · ${said}` : said;
      return { ...base, glyph: verdictGlyph(verdict), label: verdictLabel(verdict), how };
    }
    if (same && verdict.freshness.state !== "stale") {
      const label = `${verdictLabel(verdict)}, for the files as they were`;
      return { ...base, glyph: verdictGlyph(verdict), label, how: said, reading: true };
    }
    // Its check ran again and couldn't say anything: that's the news.
    const late = last && (last.endedAt ?? "") > verdict.at ? couldNot(last, e.now) : "";
    const was =
      verdict.status === "overridden" ? `failure accepted ${when(verdict.at, e.now)}` : said;
    const why = staleWords(verdict.freshness) || "before you edited this";
    const how = cannotRun(criterion, e) || late || `${was}, ${why}`;
    return { ...base, glyph: "unverified", label: "Not proven now", how };
  }
  const how =
    criterion.kind === "command"
      ? cannotRun(criterion, e) || (last && couldNot(last, e.now)) || "not run yet"
      : "";
  return { ...base, glyph: "unverified", label: "Not proven yet", how };
}

/** Why its check can't run until you decide something. */
function cannotRun(c: Criterion, e: Evidence): string {
  const state = c.checkId && e.defs.get(c.checkId)?.state;
  if (state === "disabled") return "its check is turned off";
  return state === "needsReapproval" ? "its script changed, so it waits for your approval" : "";
}

/** Why its newest run is no verdict. */
function couldNot(run: CheckRun, now: Date): string {
  const at = when(run.endedAt, now);
  if (run.status === "timedOut") return `timed out ${at}`;
  // A reproduction check (M4.4): the pass is for you to look at first.
  if (run.needsReview) return `passed ${at}, but this attempt changed what tests it`;
  return run.status === "errored" ? `couldn't run ${at}` : "";
}

/** The check's run going on for this attempt, and its newest finished one. */
function runsOf(c: Criterion, e: Evidence) {
  let live: CheckRun | null = null;
  let last: CheckRun | null = null;
  if (c.kind !== "command" || !c.checkId) return { live, last };
  for (const r of e.runs) {
    if (r.checkId !== c.checkId || r.threadId !== e.threadId || r.target === "base") continue;
    if (isLive(r)) live = r;
    else if (r.status !== "cancelled" && (r.endedAt ?? "") >= (last?.endedAt ?? "")) last = r;
  }
  return { live, last };
}

/** What you can do about a criterion, on its line. */
export type Act = "run" | "approve" | "signOff" | "accept";

export function actsFor(s: Standing, def: CheckDef | undefined): readonly Act[] {
  if (s.criterion.kind !== "command") return s.met ? [] : ["signOff"];
  if (s.live || def?.state === "disabled") return [];
  if (def?.state === "needsReapproval") return ["approve"];
  return s.glyph === "failed" && !s.reading ? ["run", "accept"] : ["run"];
}

/** Your own sign-off or override, while it's the one that counts: it can be taken back. */
export function ownWord(s: Standing): Verdict | null {
  const v = s.verdict;
  if (!v || v.freshness.state === "stale") return null;
  return v.status === "signedOff" || v.status === "overridden" ? v : null;
}

/** "1 of 3 met". */
export function metLine(standings: readonly Standing[]): string {
  return `${standings.filter((s) => s.met).length} of ${standings.length} met`;
}

/** An engine refusal ("CODE · message") in plain words. Others stay as the engine said them. */
export function plainly(error: string): string {
  const at = error.indexOf(" · ");
  const code = at < 0 ? "" : error.slice(0, at);
  switch (code) {
    case "STALE_EVIDENCE":
      return "The files changed while you looked. Look again, then decide.";
    case "REVISION_CONFLICT":
      return "It changed since you opened it. Look again, then try once more.";
    case "PROJECT_UNTRUSTED":
      return "Trust this project first: a command here runs on this computer.";
    case "NOT_GIT":
      return "Done when needs a Git project.";
    case "LEASE_BUSY":
    case "THREAD_BUSY":
      return "Something else is using this checkout. Try again when it's done.";
    default:
      return at < 0 ? error : error.slice(at + 3);
  }
}

const TOOL =
  /^(\.{0,2}[\\/])?(pnpm|npm|npx|yarn|bun|node|deno|cargo|python3?|pytest|uv|poetry|ruff|mypy|tsc|eslint|biome|vitest|jest|playwright|dotnet|mvn|gradlew?|rspec|xcodebuild|cmake|ctest|docker|git|pwsh)(\.(cmd|exe|bat|sh))?(\s|$)|^(go|make|just|mix|swift|rake) (test|check|lint|vet|build|ci)\b/;
/** Words a sentence about a command has and the command itself doesn't: "pnpm check passes". */
const PROSE = /\b(pass(es|ing)?|works?|succeeds?|green|should|must|is|are|the)\b/i;

/** Whether a picked text is a command to run, not a sentence. Only a first guess for the dialog. */
export function looksLikeCommand(text: string): boolean {
  const t = text.trim();
  return !/[\r\n]/.test(t) && TOOL.test(t) && !PROSE.test(t);
}
