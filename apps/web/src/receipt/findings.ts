// An attempt's findings in the client: which are open, in what order, and in what words
// (protocol.md §5.4a). The engine says where their lines are now and which ones are gone.
import type { ClientState, EntityOf } from "@mythra/client";
import { useSelector } from "../data/hooks.ts";
import { byText } from "../locale.ts";
import { memoBy } from "../thread-about/data.ts";

export type Finding = EntityOf<"finding">;
type Severity = Finding["severity"];

/** Worst first, as in the message Request changes writes. */
const RANK: readonly Severity[] = ["blocker", "shouldFix", "note"];
const WORD: Partial<Record<Severity, string>> = {
  blocker: "Blocker",
  shouldFix: "Should fix",
  note: "Note",
};

export const SEVERITIES = [
  { value: "blocker", label: "Blocker" },
  { value: "shouldFix", label: "Should fix" },
  { value: "note", label: "Note" },
] as const;

export const severityWord = (s: Severity): string => WORD[s] ?? String(s);

const rank = (f: Finding) => (RANK.includes(f.severity) ? RANK.indexOf(f.severity) : RANK.length);

export const byWeight = (a: Finding, b: Finding): number =>
  rank(a) - rank(b) ||
  byText(a.path, b.path) ||
  a.startLine - b.startLine ||
  (a.createdAt < b.createdAt ? -1 : 1);

const findingsOf = memoBy(
  (table: ClientState["entities"]["finding"], threadId: string): readonly Finding[] =>
    [...table.values()].filter((f) => f.attemptThreadId === threadId).sort(byWeight),
);

/** Every finding on one attempt, worst first; the task topic brings them. */
export const useFindings = (threadId: string): readonly Finding[] =>
  useSelector((s) => findingsOf(s.entities.finding, threadId));

/** "1 blocker, 2 to fix, 1 note": the open ones, by weight. */
export function openWords(findings: readonly Finding[]): string {
  const open = findings.filter((f) => !f.resolvedAt);
  const n = (s: Severity) => open.filter((f) => f.severity === s).length;
  const [blockers, fixes] = [n("blocker"), n("shouldFix")];
  const notes = open.length - blockers - fixes;
  return [
    blockers && `${blockers} ${blockers === 1 ? "blocker" : "blockers"}`,
    fixes && `${fixes} to fix`,
    notes && `${notes} ${notes === 1 ? "note" : "notes"}`,
  ]
    .filter(Boolean)
    .join(", ");
}
