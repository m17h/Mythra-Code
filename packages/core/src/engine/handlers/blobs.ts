// What clients hand the engine as bytes. `blob.put` (protocol.md §4.3): an image to attach, checked by its bytes and stored once by its
// sha256 before the command's receipt commits. A retry with the same cmd.id gets the receipt; a new
// upload of the same bytes gets the same blob, so neither can make a second copy.
import { putAttachment } from "../../visuals/attachments.ts";
import type { CheckOutcome } from "../../visuals/check.ts";
import { type HandlerTable, onGlobal } from "./context.ts";

export const blobHandlers: HandlerTable = {
  "blob.put": async (ctx, a: { name: string; mime: string; dataBase64: string }) => {
    // The client's `mime` is only a hint; the result says what the bytes are.
    const blob = await putAttachment(ctx.core.ports.blobs, a);
    return onGlobal(ctx, (tx) => {
      tx.result = { blob };
    });
  },
  /** A window's picture of a page, for the agent waiting for it. The engine keeps none of it. */
  "visual.checked": (ctx, a: { checkId: string; outcome: CheckOutcome }) =>
    onGlobal(ctx, (tx) => {
      ctx.core.checks.answer(a.checkId, a.outcome);
      tx.result = {};
    }),
};
