// Plain words for what the engine reports on a Receipt: check results and risk flags.
import type { EntityOf } from "@mythra/client";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

type CheckRun = EntityOf<"checkRun">;
type Receipt = EntityOf<"receipt">;
type Risk = Receipt["risks"][number];
/** A risk, or why a reproduction's pass needs a look. */
export type Flagged = Pick<Risk, "paths" | "detail"> & { kind: string };

export function checkWord(status: CheckRun["status"]): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "preparing":
      return "Preparing";
    case "running":
      return "Running";
    case "verifying":
      return "Verifying";
    case "passed":
      return "Passed";
    case "failed":
      return "Failed";
    case "errored":
      return "Couldn't run";
    case "timedOut":
      return "Timed out";
    case "cancelled":
      return "Cancelled";
    default:
      return String(status);
  }
}

/** "exit 1 · 0.4 s": the command's own exit code when it failed (not a stop's), and its time. */
export function checkFacts(run: Pick<CheckRun, "status" | "exitCode" | "durationMs">): string {
  const own = run.status === "failed" || run.status === "errored";
  const exit = own && run.exitCode !== undefined ? `exit ${run.exitCode}` : "";
  return [exit, duration(run.durationMs)].filter(Boolean).join(" · ");
}

export function checkGlyph(status: CheckRun["status"]): GlyphKind {
  switch (status) {
    case "passed":
      return "passed";
    case "failed":
    case "errored":
    case "timedOut":
      return "failed";
    case "queued":
      return "queued";
    case "cancelled":
      return "stopped";
    default:
      return "working";
  }
}

const RISK: Partial<Record<Risk["kind"], string>> = {
  testsDeleted: "Tests deleted",
  testsModified: "Tests changed",
  testsSkipped: "Tests skipped",
  dependencyChanged: "Dependencies changed",
  lockfileChanged: "Lockfile changed",
  ciChanged: "CI configuration changed",
  secretFileTouched: "A secrets file was touched",
  checkInputChanged: "A file a check depends on changed",
  configChanged: "Tooling configuration changed",
  filesDeleted: "Files deleted",
  secretAdded: "Something that looks like a credential was added",
  largeDiff: "Large change",
  binaryChanged: "Binary files changed",
  outsideCheckoutWrite: "Wrote outside its checkout",
  reproScriptEdited: "A reproduction script was edited",
};

/**
 * Whether the tests it changed only gained lines, so every test that was there still says what it
 * said. Rewriting what a test expects never looks like this. A list that was cut can't tell.
 */
export function onlyAdded(risk: Flagged, files: Receipt["files"]): boolean {
  if (risk.kind !== "testsModified" || risk.detail) return false;
  return risk.paths.every((path) => {
    const f = files.find((x) => x.path === path);
    return f?.status === "modified" && !f.binary && f.deletions === 0;
  });
}

export function riskWord(risk: Risk, files: Receipt["files"]): string {
  if (onlyAdded(risk, files)) return "Lines added to tests";
  return RISK[risk.kind] ?? String(risk.kind);
}

/** "4.2 s", "1m 05s", "2h 3m". */
export function duration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(Math.floor(s % 60)).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function outcomeWord(outcome: EntityOf<"receipt">["outcome"]): string {
  if (outcome === "completed") return "Finished";
  if (outcome === "interrupted") return "Stopped";
  if (outcome === "failed") return "Failed";
  return String(outcome);
}
