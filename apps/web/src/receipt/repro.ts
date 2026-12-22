// What a reproduction check says about an attempt (product.md §2.7, M4.4), read from its two runs:
// the task's starting files and what the attempt left. A pass counts only against a start that
// failed, never when the attempt changed the tests that judge it, and only while the files are the
// ones that passed (M4.2). An approved script isn't among those tests: the version that was approved
// ran, whatever the attempt did to it (decisions/0016). Also what an attempt did to tests at all,
// which the ordinary checks need said beside their passes. Pure, so it is tested alone.
import type { EntityOf } from "@mythra/client";
import { isLive, staleWords } from "../done-when/model.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";
import { type Flagged, onlyAdded } from "./words.ts";

type CheckRun = EntityOf<"checkRun">;
type CheckDefinition = EntityOf<"checkDefinition">;
type Receipt = EntityOf<"receipt">;
type Ran = Pick<CheckRun, "status" | "needsReview" | "freshness">;

/** A check that hangs shows its problem too. */
const FAILS = new Set<string>(["failed", "timedOut"]);

/** A run that ended without a result, and on which files. */
const noResult = (r: Ran, files: string) =>
  r.status === "cancelled"
    ? `Stopped before it finished on ${files}.`
    : `It couldn't run on ${files}.`;

export interface Verdict {
  glyph: GlyphKind;
  text: string;
}

/** What the two runs show, together. `glyph` is a pass only for a problem that's really gone. */
export function verdict(base: Ran | undefined, own: Ran | undefined): Verdict {
  if (isLive(base) || isLive(own)) return { glyph: "working", text: "Running on its own copies." };
  if (!own || !base) return { glyph: "unverified", text: "Not run on these files yet." };
  const ownFails = FAILS.has(own.status);
  if (own.status !== "passed" && !ownFails) {
    return { glyph: "unverified", text: noResult(own, "this attempt's files") };
  }
  const old = staleWords(own.freshness);
  if (old) {
    const text = `Not proven now: it ran here ${old}. The next Receipt runs it again.`;
    return { glyph: "unverified", text };
  }
  if (base.status === "passed") {
    return ownFails
      ? { glyph: "failed", text: "It passes on the starting files and fails here." }
      : {
          glyph: "unverified",
          text: "It passes on the starting files too, so it doesn't show the problem.",
        };
  }
  if (!FAILS.has(base.status)) {
    const why = noResult(base, "the starting files");
    return { glyph: "unverified", text: `${why} There's nothing to compare with.` };
  }
  if (ownFails) return { glyph: "failed", text: "It still fails here." };
  if (!own.needsReview?.length) {
    return { glyph: "passed", text: "It fails on the starting files and passes here." };
  }
  const what = own.needsReview.every((r) => r.kind === "configChanged") ? "how tests run" : "tests";
  return {
    glyph: "unverified",
    text: `It passes here, but this attempt changed ${what}. Look before you trust the pass.`,
  };
}

/** One check on the Receipt: its definition (gone once removed) and its two runs. */
export interface ReproCheck {
  checkId: string;
  def: CheckDefinition | undefined;
  base: CheckRun | undefined;
  own: CheckRun | undefined;
}

/**
 * The task's reproduction checks: the ones this Receipt's runs name, then any made since. Runs of an
 * older version of a check aren't results any more: its command or approved scripts changed.
 */
export function reproChecks(
  receipt: Pick<Receipt, "taskId" | "reproRunIds">,
  runs: ReadonlyMap<string, CheckRun>,
  defs: ReadonlyMap<string, CheckDefinition>,
): ReproCheck[] {
  const checks = new Map<string, ReproCheck>();
  const at = (checkId: string) => {
    let c = checks.get(checkId);
    if (!c) {
      c = { checkId, def: defs.get(checkId), base: undefined, own: undefined };
      checks.set(checkId, c);
    }
    return c;
  };
  for (const id of receipt.reproRunIds ?? []) {
    const run = runs.get(id);
    if (!run) continue;
    const c = at(run.checkId);
    if (c.def && c.def.version !== run.checkVersion) continue;
    if (run.target === "base") c.base = run;
    else c.own = run;
  }
  for (const d of defs.values()) {
    if (d.kind === "reproduction" && d.taskId === receipt.taskId) at(d.id);
  }
  return [...checks.values()];
}

type Reason = NonNullable<CheckRun["needsReview"]>[number];

const REASON: Partial<Record<Reason["kind"], string>> = {
  reproScriptUnapproved: "Wrote a script for this check that you haven't approved",
  // On a run from before `replacedScripts`, which its next run replaces.
  reproScriptEdited: "Edited this check's script. The version you approved ran instead",
  testsDeleted: "Deleted tests",
  testsSkipped: "Skips tests",
  testsModified: "Changed tests",
  configChanged: "Changed how tests run",
};

export interface Touched {
  text: string;
  paths: readonly string[];
  /** The check's own scripts, whose version from this attempt can be approved. */
  scripts: boolean;
}

/**
 * What the attempt did to what judges it, beside its run. An edit to an approved script stays in
 * sight, and `counts` says that it takes nothing from this pass.
 */
export function touched(own: CheckRun, counts: boolean): Touched[] {
  const reasons = (own.needsReview ?? []).map((r) => ({
    text: REASON[r.kind] ?? "Changed what tests it",
    paths: r.paths,
    scripts: r.kind.startsWith("reproScript"),
  }));
  if (!own.replacedScripts) return reasons;
  const text = `Edited this check's script. The version you approved ran instead${soItCounts(counts)}`;
  return [{ text, paths: own.replacedScripts, scripts: true }, ...reasons];
}

export const soItCounts = (counts: boolean): string => (counts ? ", so the pass counts" : "");

const TESTS: Partial<Record<string, string>> = {
  testsDeleted: "deleted",
  testsSkipped: "skipped",
  testsModified: "changed",
};

/** What the attempt did to tests: "deleted and changed", with the files. Null when it left them alone. */
export function testsTouched(
  risks: readonly Flagged[],
  files: Receipt["files"],
): { did: string; paths: readonly string[] } | null {
  const hits = risks.filter((r) => TESTS[r.kind]);
  if (hits.length === 0) return null;
  const did = hits.map((r) => (onlyAdded(r, files) ? "added lines to" : TESTS[r.kind]));
  return { did: did.join(" and "), paths: [...new Set(hits.flatMap((r) => r.paths))] };
}
