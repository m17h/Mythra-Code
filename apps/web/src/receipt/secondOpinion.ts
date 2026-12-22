// What a Receipt shows of second opinions (protocol.md §5.4b, M4.7): the attempt's reviews, how each one
// stands, and which providers could give one. All of it is what the engine reports. What they found is
// in the attempt's findings, with the user's own (findings.ts).
import type { ClientState, EntityOf } from "@mythra/client";
import { accessChoices } from "../composer/binding.ts";
import { memoBy } from "../thread-about/data.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";
import { type Finding, openWords } from "./findings.ts";

type Provider = EntityOf<"provider">;
export type ReviewRun = EntityOf<"reviewRun">;

/** An attempt's reviews, newest first. */
export const reviewsOf = memoBy(
  (table: ClientState["entities"]["reviewRun"], threadId: string): readonly ReviewRun[] =>
    [...table.values()]
      .filter((r) => r.attemptThreadId === threadId)
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0)),
);

/** Where a review stands: the engine's word for it, and what's left of what it found once it ended. */
export function standing(
  run: Pick<ReviewRun, "status" | "rawText">,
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
      const none = run.rawText ? "Answered in its own words" : "Found nothing to fix";
      const all =
        found.length === 1 ? "1 finding, resolved" : `${found.length} findings, all resolved`;
      return { glyph: "done", text: found.length > 0 ? openWords(found) || all : none };
    }
    default:
      return { glyph: "unverified", text: "Unknown" };
  }
}

/** Who could review an attempt: any provider but the one that wrote it, with a read-only mode. */
export function reviewersFor(providers: Iterable<Provider>, author: string): Provider[] {
  return [...providers].filter(
    (p) =>
      p.id !== author &&
      accessChoices(p.capabilities.permissionModes).some((c) => c.level === "readOnly"),
  );
}
