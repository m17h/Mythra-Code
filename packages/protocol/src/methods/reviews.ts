// Commands: a second opinion on an attempt (M4.7, protocol.md §5.4b).
import { z } from "zod";
import { AccountId } from "../entities/index.ts";
import { ReceiptId, ReviewRunId, ThreadId } from "../ids.ts";
import { Billing, Empty, ProviderId } from "../primitives.ts";
import { command, none } from "./define.ts";

export const reviewCommands = {
  /**
   * Has another provider review what a Receipt describes, read-only. The user's own act: refused for
   * an agent, whatever its scopes. The engine picks the provider's read-only mode. `billing` is who
   * the user was told would pay; BILLING_AMBIGUOUS when that isn't so any more. It answers once the
   * review is claimed; `ReviewRun.status` on the task topic says how it goes.
   */
  "review.start": command(
    "send",
    none,
    z.object({
      threadId: ThreadId,
      /** The attempt's newest Receipt, as the user saw it. */
      receiptId: ReceiptId,
      /** Any provider but the one that wrote the attempt. */
      provider: ProviderId,
      model: z.string().min(1),
      effort: z.string().nullable().optional(),
      /** Which of the provider's sign-ins (M3.38). Absent: its default. */
      account: AccountId.optional(),
      billing: Billing,
    }),
    z.object({ reviewRunId: ReviewRunId }),
    "M4",
  ),
  /** Stops a running review. Nothing it wrote is kept. */
  "review.cancel": command("stop", none, z.object({ reviewRunId: ReviewRunId }), Empty, "M4"),
} as const;
