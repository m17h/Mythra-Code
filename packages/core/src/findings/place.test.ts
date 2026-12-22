import type { FindingId, Receipt, ReceiptId, TaskId, ThreadId } from "@mythra/protocol";
import { expect, it } from "vitest";
import { unpinnedFinding } from "./add.ts";
import { placeOnNewest } from "./place.ts";

it("keeps a finding that's on no line open on the newest Receipt, without asking Git", async () => {
  const { finding, anchor } = unpinnedFinding({
    taskId: "tsk_1" as TaskId,
    attemptThreadId: "thr_1" as ThreadId,
    receiptId: "rcp_1" as ReceiptId,
    severity: "shouldFix",
    body: "There's no test for refunds.",
    source: "review",
  });
  const own = { ...finding, id: "fnd_1" as FindingId, createdAt: "2026-12-21T10:00:00.000Z" };
  const receipt = { id: "rcp_2" } as Receipt;
  const problems: unknown[] = [];
  const host = { log: (_: string, err: unknown) => problems.push(err) } as never;
  const placed = await placeOnNewest(host, [{ finding: own, anchor, receipt }]);
  expect(placed).toEqual([{ ...own, receiptId: "rcp_2" }]);
  expect(problems).toEqual([]);
});
