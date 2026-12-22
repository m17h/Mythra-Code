// Where an attempt stands, in a word. The bug it guards (seen in the acceptance demo, M4.9): the
// Receipt's table said "Ready to review" for an attempt the Inbox and the sidebar showed as failed.
import { expect, it } from "vitest";
import { attemptState } from "./data.ts";

const thread = { activity: "idle", review: "unreviewed", latestReceiptId: "rcp" } as never;
const entry = (kind: string) => [{ kind }] as never;

it("says the checks failed where the Inbox does", () => {
  expect(attemptState(thread, entry("checksFailed"))).toBe("Checks failed");
  expect(attemptState(thread, entry("readyToReview"))).toBe("Ready to review");
});
