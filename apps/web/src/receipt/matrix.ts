// A task's attempts side by side (product.md §2.6, screens.md › Receipt): one row per thing to
// compare, one cell per attempt. Each cell says what the engine knows about that attempt's own files,
// by the rules the Receipt's sections use; nothing here decides a pass. Pure, so it is tested alone.
import type { ClientState, EntityOf } from "@mythra/client";
import {
  type CheckDef,
  type CheckRun,
  type Criterion,
  type Standing,
  staleWords,
  standingOf,
} from "../done-when/model.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";
import { isStale, runsNow } from "./evidence.ts";
import { type Finding, openWords } from "./findings.ts";
import { type ReproCheck, reproChecks, soItCounts, testsTouched, verdict } from "./repro.ts";
import { checkFacts, checkGlyph, checkWord, type Flagged, riskWord } from "./words.ts";

type Thread = EntityOf<"thread">;
type Receipt = EntityOf<"receipt">;

export interface Lines {
  added: number;
  removed: number;
}

export interface Cell {
  glyph?: GlyphKind;
  text: string;
  /** Read out with the glyph, when the text alone doesn't say what it means. */
  label?: string;
  /** A quieter second line. */
  detail?: string;
  /** What to look at before trusting the rest, with the files it's about. */
  flags?: readonly { text: string; paths: readonly string[]; lines?: Lines }[];
  /** What it changed, in lines. */
  lines?: Lines;
  /** From before the attempt's files changed: drawn as a ghost. */
  ghost?: boolean;
}

export interface MatrixRow {
  key: string;
  name: string;
  /** The name is a command. */
  code?: boolean;
  command?: string;
  /** On the files the task started with; only a reproduction check runs there. */
  start?: Cell | undefined;
  /** One per attempt, in their order; null: nothing to say yet. */
  cells: readonly (Cell | null)[];
}

/** What the client holds about the task. */
export interface Held {
  receipts: ReadonlyMap<string, Receipt>;
  criteria: readonly Criterion[];
  verdicts: ClientState["entities"]["criterionEvaluation"];
  runs: ClientState["entities"]["checkRun"];
  defs: ClientState["entities"]["checkDefinition"];
  findings: ClientState["entities"]["finding"];
  now: Date;
}

export const receiptOf = (t: Thread, h: Pick<Held, "receipts">): Receipt | undefined =>
  t.latestReceiptId ? h.receipts.get(t.latestReceiptId) : undefined;

export function matrixRows(attempts: readonly Thread[], h: Held): MatrixRow[] {
  const own = attempts.map((t) => {
    const runs = [...h.runs.values()].filter((r) => r.threadId === t.id);
    const receipt = receiptOf(t, h);
    return {
      receipt,
      evidence: {
        threadId: t.id,
        verdicts: [...h.verdicts.values()].filter((v) => v.threadId === t.id),
        runs,
        defs: h.defs,
        now: h.now,
      },
      checks: receipt ? runsNow(receipt, runs) : [],
      repro: receipt ? reproChecks(receipt, h.runs, h.defs) : [],
      findings: [...h.findings.values()].filter((f) => f.attemptThreadId === t.id),
    };
  });
  const each = (cell: (a: (typeof own)[number]) => Cell | null) => own.map(cell);
  const rows: MatrixRow[] = h.criteria.map((c) => ({
    key: c.id,
    name: c.text,
    code: c.kind === "command",
    cells: each((a) => criterionCell(standingOf(c, a.evidence), a.evidence.runs, a.receipt)),
  }));

  for (const checkId of idsOf(own.map((a) => a.repro))) {
    const checks = own.map((a) => a.repro.find((c) => c.checkId === checkId));
    const start = checks.find((c) => c?.base)?.base;
    rows.push({
      ...named(checkId, h.defs, start ?? checks.find((c) => c?.own)?.own),
      start: start && runCell(start),
      cells: checks.map((c, i) => (c ? reproCell(c, own[i]?.receipt?.files ?? []) : null)),
    });
  }

  // A check a criterion is proven by is that criterion's row.
  const proving = new Set(h.criteria.map((c) => c.checkId));
  for (const checkId of idsOf(own.map((a) => a.checks))) {
    if (proving.has(checkId as Criterion["checkId"])) continue;
    const runs = own.map((a) => a.checks.find((r) => r.checkId === checkId));
    rows.push({
      ...named(
        checkId,
        h.defs,
        runs.find((r) => r),
      ),
      cells: runs.map((r, i) => (r ? checkCell(r, own[i]?.receipt) : null)),
    });
  }

  rows.push({ key: "risks", name: "Risks", cells: each((a) => risksCell(a.receipt)) });
  if (own.some((a) => a.findings.length > 0)) {
    rows.push({ key: "findings", name: "Findings", cells: each((a) => findingsCell(a.findings)) });
  }
  rows.push({ key: "changes", name: "Changes", cells: each((a) => changesCell(a.receipt)) });
  return rows;
}

/** Every check these lists name, in the order they first come up. */
const idsOf = (lists: readonly (readonly { checkId: string }[])[]): string[] => [
  ...new Set(lists.flat().map((x) => x.checkId)),
];

function named(checkId: string, defs: Held["defs"], run: CheckRun | undefined) {
  const def: CheckDef | undefined = defs.get(checkId as CheckDef["id"]);
  const command = def?.command ?? run?.command ?? "";
  const name = def?.name ?? command;
  return { key: checkId, name, ...(name === command ? { code: true } : { command }) };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A command's pass here is its check's, with the same flags beside it. Your own sign-off has none. */
function criterionCell(s: Standing, runs: readonly CheckRun[], receipt: Receipt | undefined): Cell {
  const evidence = s.glyph === "passed" ? s.verdict?.evidence : undefined;
  const ran = evidence?.kind === "checkRun" ? evidence.checkRunId : null;
  const run = runs.find((r) => r.id === ran);
  const files = receipt?.files ?? [];
  const flags =
    run?.kind === "reproduction"
      ? reproFlags(run, s.met, files)
      : testsFlag((ran && receipt?.risks) || [], files);
  return {
    glyph: s.glyph,
    label: s.label,
    text: capital(s.how || s.label),
    ghost: s.reading,
    flags,
  };
}

function runCell(run: CheckRun): Cell {
  const stale = isStale(run);
  return {
    glyph: checkGlyph(run.status),
    text: checkWord(run.status),
    label: "",
    detail: stale ? staleWords(run.freshness) : checkFacts(run),
    ghost: stale,
  };
}

type Flag = NonNullable<Cell["flags"]>[number];

/** An attempt that changed tests can pass its own: that's said beside the pass. */
function testsFlag(risks: readonly Flagged[], files: Receipt["files"]): Flag[] {
  const touched = testsTouched(risks, files);
  return touched ? [{ text: `It ${touched.did} tests`, paths: touched.paths }] : [];
}

function checkCell(run: CheckRun, receipt: Receipt | undefined): Cell {
  const flags = run.status === "passed" && receipt ? testsFlag(receipt.risks, receipt.files) : [];
  return { ...runCell(run), flags };
}

/** The result here, marked as a pass only when it shows the problem is gone (`verdict`). */
function reproCell(c: ReproCheck, files: Receipt["files"]): Cell {
  const { glyph, text } = verdict(c.base, c.own);
  if (glyph === "working") return { glyph, text: "Running", label: "" };
  if (!c.own || !c.base) return { glyph, text: "Not run yet", label: "" };
  const passed = c.own.status === "passed";
  const vain = passed && c.base.status === "passed";
  return {
    ...runCell(c.own),
    glyph,
    label: text,
    ...(vain ? { detail: "passes on the starting files too" } : {}),
    flags: passed ? reproFlags(c.own, glyph === "passed", files) : [],
  };
}

type Reason = NonNullable<CheckRun["needsReview"]>[number];

const DID: Partial<Record<Reason["kind"], string>> = {
  reproScriptUnapproved: "It wrote a script for this check that nobody approved",
  reproScriptEdited: "It edited this check's script. The approved one ran",
  configChanged: "It changed how tests run",
};

/**
 * What the attempt did to what judges a pass here, shortly (`touched` has it in full). Only an edit to
 * the approved script leaves the pass standing: that one never ran.
 */
function reproFlags(run: CheckRun, counts: boolean, files: Receipt["files"]): Flag[] {
  const reasons = run.needsReview ?? [];
  const other = reasons.filter((r) => !testsTouched([r], files));
  const text = `It edited this check's script. The approved one ran${soItCounts(counts)}`;
  return [
    ...(run.replacedScripts ? [{ text, paths: run.replacedScripts }] : []),
    ...testsFlag(reasons, files),
    ...other.map((r) => ({ text: DID[r.kind] ?? "It changed what tests it", paths: r.paths })),
  ];
}

function risksCell(r: Receipt | undefined): Cell | null {
  if (!r) return null;
  if (r.risks.length === 0) return { text: "None found", ghost: isStale(r) };
  const flags = r.risks.map((x) => {
    const lines = x.kind === "testsModified" ? linesIn(x.paths, r.files) : undefined;
    return { text: riskWord(x, r.files), paths: x.paths, ...(lines && { lines }) };
  });
  return { text: "", flags, ghost: isStale(r) };
}

/** What changed in these files, in lines. */
function linesIn(paths: readonly string[], files: Receipt["files"]): Lines {
  const these = files.filter((f) => paths.includes(f.path));
  const sum = (of: (f: Receipt["files"][number]) => number) => these.reduce((n, f) => n + of(f), 0);
  return { added: sum((f) => f.insertions), removed: sum((f) => f.deletions) };
}

function findingsCell(findings: readonly Finding[]): Cell {
  const open = findings.filter((f) => !f.resolvedAt).length;
  if (open > 0) return { text: `${open} open`, detail: openWords(findings) };
  return { text: findings.length > 0 ? "All resolved" : "None" };
}

function changesCell(r: Receipt | undefined): Cell | null {
  if (!r) return null;
  const { files, insertions: added, deletions: removed } = r.stats;
  const text = files === 0 ? "No files" : `${files} ${files === 1 ? "file" : "files"}`;
  return { text, ...(files ? { lines: { added, removed } } : {}), ghost: isStale(r) };
}
