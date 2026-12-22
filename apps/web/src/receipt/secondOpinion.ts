// What a Receipt shows of second opinions (protocol.md §5.4b, M4.7): the attempt's reviews, what each
// one found, and which providers could give one. All of it is what the engine reports.
import type { ClientState, EntityOf } from "@mythra/client";
import { isPinned } from "@mythra/protocol";
import { accessChoices } from "../composer/binding.ts";
import { memoBy } from "../thread-about/data.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

type Entities = ClientState["entities"];
type Provider = EntityOf<"provider">;
export type ReviewRun = EntityOf<"reviewRun">;
export type Finding = EntityOf<"finding">;

/** An attempt's reviews, newest first. */
export const reviewsOf = memoBy(
  (table: Entities["reviewRun"], threadId: string): readonly ReviewRun[] =>
    [...table.values()]
      .filter((r) => r.attemptThreadId === threadId)
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0)),
);

const WORST_FIRST: readonly string[] = ["blocker", "shouldFix", "note"];
const rank = (f: Finding) => (WORST_FIRST.indexOf(f.severity) + 4) % 4;

/** What a review found: worst first, then in the order of the files, and what names none last. */
export const findingsOf = memoBy(
  (table: Entities["finding"], reviewRunId: string): readonly Finding[] =>
    [...table.values()]
      .filter((f) => f.reviewRunId === reviewRunId)
      .sort(
        (a, b) =>
          rank(a) - rank(b) ||
          Number(a.path === "") - Number(b.path === "") ||
          (a.path < b.path ? -1 : a.path > b.path ? 1 : a.startLine - b.startLine),
      ),
);

/** "src/a.ts:12–14", or the file alone. Empty when it names none. */
export function placeOf(f: Pick<Finding, "path" | "startLine" | "endLine">): string {
  if (!isPinned(f)) return f.path;
  return `${f.path}:${f.startLine}${f.endLine > f.startLine ? `–${f.endLine}` : ""}`;
}

export function severityWord(severity: Finding["severity"]): string {
  if (severity === "blocker") return "Blocker";
  return severity === "shouldFix" ? "Should fix" : "Note";
}

/** Where a review stands: the engine's word for it, and what it found once it ended. */
export function standing(
  run: Pick<ReviewRun, "status" | "rawFindingId">,
  found: readonly Finding[],
): { glyph: GlyphKind; text: string } {
  switch (run.status) {
    case "running":
      return { glyph: "working", text: "Reading the changes" };
    case "failed":
      return { glyph: "failed", text: "Didn't finish" };
    case "cancelled":
      return { glyph: "stopped", text: "Cancelled" };
    case "done": {
      const read = found.filter((f) => f.id !== run.rawFindingId);
      const none = run.rawFindingId ? "Answered in its own words" : "Found nothing to fix";
      return { glyph: "done", text: tally(read) || none };
    }
    default:
      return { glyph: "unverified", text: "Unknown" };
  }
}

/** "1 blocker · 2 to fix · 1 note". */
function tally(found: readonly Finding[]): string {
  const [blockers = 0, toFix = 0, notes = 0] = [0, 1, 2].map(
    (r) => found.filter((f) => rank(f) === r).length,
  );
  return [
    blockers && `${blockers} ${blockers === 1 ? "blocker" : "blockers"}`,
    toFix && `${toFix} to fix`,
    notes && `${notes} ${notes === 1 ? "note" : "notes"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Who could review an attempt: any provider but the one that wrote it, with a read-only mode. */
export function reviewersFor(providers: Iterable<Provider>, author: string): Provider[] {
  return [...providers].filter(
    (p) =>
      p.id !== author &&
      accessChoices(p.capabilities.permissionModes).some((c) => c.level === "readOnly"),
  );
}
