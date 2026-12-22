// The findings commands (protocol.md §5.4a). A finding's lines are looked up before the lane, which
// never waits for Git; resolving and reopening say what it should be, so doing it twice is nothing.
import type { FindingId, FindingSeverity, ReceiptId, ThreadId } from "@mythra/protocol";
import { EngineError, notFound } from "../engine/errors.ts";
import { type HandlerCtx, type HandlerTable, onGlobal } from "../engine/handlers/context.ts";
import { loadDoc } from "../engine/rows.ts";
import { addFinding, locateFinding } from "./add.ts";
import { type PlacedFinding, updateFinding } from "./records.ts";
import { requestChanges } from "./request.ts";

interface AddArgs {
  threadId: ThreadId;
  receiptId: ReceiptId;
  path: string;
  side: "new" | "old";
  startLine: number;
  endLine: number;
  severity: FindingSeverity;
  body: string;
}

export const findingHandlers: HandlerTable = {
  "findings.add": async (ctx, a: AddArgs) => {
    userOnly(ctx);
    const found = await locateFinding(ctx.core, { ...a, source: "user" });
    return onGlobal(ctx, (tx, at) => {
      tx.result = { findingId: addFinding(ctx.core, tx, found, at).id };
    });
  },
  "findings.resolve": (ctx, a: { findingId: FindingId }) => settle(ctx, a.findingId, true),
  "findings.reopen": (ctx, a: { findingId: FindingId }) => settle(ctx, a.findingId, false),
  "attempt.requestChanges": requestChanges,
};

/** The user's review is their own word: the agent it's about can't add to it or close it. */
function userOnly(ctx: HandlerCtx): void {
  if (ctx.cmd.principal.kind === "agent") {
    throw new EngineError("FORBIDDEN", "only the user writes, resolves or reopens a finding here");
  }
}

function settle(ctx: HandlerCtx, id: FindingId, resolved: boolean) {
  userOnly(ctx);
  return onGlobal(ctx, async (tx, at) => {
    const f = await loadDoc<PlacedFinding>(ctx.core.store, "findings", id);
    if (!f) throw notFound("finding", id);
    if ((f.resolvedAt !== undefined) === resolved) return;
    const { resolvedAt: _, ...open } = f;
    // Open again, the follower brings its lines to the newest Receipt.
    updateFinding(tx, resolved ? { ...open, resolvedAt: at } : open);
  });
}
