// The message Request changes starts from (product.md §2.6): the attempt's open findings, worst
// first, then the done criteria it fails. Pure and without a clock, so the same facts give the same
// text. The user reads it, may edit it, and only what they confirm is sent (request.ts).
import type { Criterion, Finding, FindingSeverity, ReviewRef } from "@mythra/protocol";
import { clip } from "../handoff/briefing.ts";

/** The whole message, in UTF-16 code units. What doesn't fit is counted, never dropped silently. */
export const MAX_MESSAGE = 24_000;
const QUOTE_LINES = 12;
const QUOTE_CHARS = 1_200;
const COMMAND_CHARS = 500;

const SEVERITY: Record<FindingSeverity, string> = {
  blocker: "Blocker",
  shouldFix: "Should fix",
  note: "Note",
};
const RANK: FindingSeverity[] = ["blocker", "shouldFix", "note"];

/** A done criterion whose check fails on the attempt's files as they are now. */
export interface FailingCriterion {
  criterion: Pick<Criterion, "id" | "text">;
  /** The run's, when it's still known. */
  exitCode?: number | undefined;
}

export interface ChangesMessage {
  /** Empty when there's nothing to ask for. */
  text: string;
  refs: ReviewRef[];
  findings: number;
  criteria: number;
}

export function changesMessage(
  open: readonly Finding[],
  failing: readonly FailingCriterion[],
): ChangesMessage {
  const findings = [...open].sort(byWeight).map((f, i) => ({
    ref: { kind: "finding", findingId: f.id } as const,
    text: findingText(f, i + 1),
  }));
  const criteria = failing.map((c) => ({
    ref: { kind: "criterion", criterionId: c.criterion.id } as const,
    text: criterionText(c),
  }));
  if (findings.length === 0 && criteria.length === 0) {
    return { text: "", refs: [], findings: 0, criteria: 0 };
  }
  // What the checks say is short and always goes in first; the findings share the rest.
  const checks = fit(criteria, MAX_MESSAGE / 2);
  const notes = fit(findings, MAX_MESSAGE - length(checks.kept));
  const parts: string[] = [];
  if (findings.length > 0) {
    parts.push("Please make these changes, then say what you did about each one.");
    parts.push(...notes.kept.map((x) => x.text));
    if (notes.left > 0) parts.push(`(${notes.left} more didn't fit in this message.)`);
  }
  if (criteria.length > 0) {
    parts.push(
      [
        findings.length > 0
          ? "These checks have to pass too, and they fail on your files as they are now:"
          : "These checks have to pass before this is done, and they fail on your files as they are now. Please fix what makes them fail, then say what you changed.",
        ...(findings.length > 0 ? [] : [""]),
        ...checks.kept.map((x) => x.text),
        ...(checks.left > 0 ? [`(${checks.left} more didn't fit in this message.)`] : []),
      ].join("\n"),
    );
  }
  return {
    text: parts.join("\n\n"),
    refs: [...notes.kept, ...checks.kept].map((x) => x.ref),
    findings: notes.kept.length,
    criteria: checks.kept.length,
  };
}

const length = (list: readonly { text: string }[]) =>
  list.reduce((n, x) => n + x.text.length + 2, 0);

/** The first ones that fit; always at least one, so a message never says only that something's left. */
function fit<T extends { text: string }>(list: readonly T[], room: number) {
  let used = 0;
  const end = list.findIndex((x, i) => {
    used += x.text.length + 2;
    return i > 0 && used > room;
  });
  const kept = end < 0 ? [...list] : list.slice(0, end);
  return { kept, left: list.length - kept.length };
}

const byWeight = (a: Finding, b: Finding) =>
  RANK.indexOf(a.severity) - RANK.indexOf(b.severity) ||
  compare(a.path, b.path) ||
  a.startLine - b.startLine ||
  compare(a.createdAt + a.id, b.createdAt + b.id);

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function findingText(f: Finding, n: number): string {
  const indent = " ".repeat(`${n}. `.length);
  const lines = [...quote(f.quote), ...f.body.split(/\r?\n/)];
  // On no line of the diff, its own text says what it's about.
  const where = f.path ? `: \`${f.path}\`, ${place(f)}` : "";
  return [
    `${n}. ${SEVERITY[f.severity]}${where}`,
    ...lines.map((l) => (l.trim() ? indent + l : "")),
  ].join("\n");
}

function place(f: Finding): string {
  const one = f.startLine === f.endLine;
  const numbers = one ? `line ${f.startLine}` : `lines ${f.startLine}-${f.endLine}`;
  if (f.side === "new") {
    if (!f.outdated) return numbers;
    return `${numbers} of an earlier version (${one ? "it has" : "they have"} changed since)`;
  }
  const removed = `${numbers} from before your change, which you removed`;
  return f.outdated ? `${removed} (${one ? "it's" : "they're"} not removed any more)` : removed;
}

function quote(text: string | undefined): string[] {
  if (!text?.trim()) return [];
  const all = text.split("\n");
  let chars = 0;
  const shown = all.filter((l, i) => {
    chars += l.length;
    return i < QUOTE_LINES && (i === 0 || chars <= QUOTE_CHARS);
  });
  const left = all.length - shown.length;
  return [
    ...shown.map((l) => `> ${clip(l, QUOTE_CHARS)}`.trimEnd()),
    ...(left > 0 ? [`> … ${left} more ${left === 1 ? "line" : "lines"}`] : []),
  ];
}

function criterionText({ criterion, exitCode }: FailingCriterion): string {
  const command = clip(criterion.text.replace(/\s+/g, " ").trim(), COMMAND_CHARS);
  return `- \`${command}\`${exitCode === undefined ? "" : ` (exit ${exitCode})`}`;
}
