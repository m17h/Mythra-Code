// The disk budget (M4.6, protocol.md §5.10b): measure again, see what can go, and remove it. The
// sizes are the `disk` topic's; the budget itself is `settings.worktrees.diskBudgetBytes`.
import { z } from "zod";
import { DiskFolder } from "../entities/disk.ts";
import { LandInventory } from "../entities/land.ts";
import { CheckoutId } from "../ids.ts";
import { Count, Empty, Rev } from "../primitives.ts";
import { command, none, query } from "./define.ts";

/** At most this many worktrees in one cleanup. */
export const DISK_CLEAN_MAX = 500;

export const diskCommands = {
  /**
   * Measures every folder again, in the background. The answers arrive on the `disk` topic; the
   * reply waits for none. Opening the topic measures what changed since, so this is for "now".
   */
  "disk.measure": command("host", none, Empty, Empty, "M4"),
  /**
   * Removes worktrees Mythra made, by the rules of Land's cleanup (decisions/0010): never one with
   * uncommitted changes, never one something works in, never a branch with commits that aren't
   * anywhere else. Nothing is forced and nothing is stopped. The inventory names every worktree
   * and branch that went or stayed, with why.
   */
  "disk.clean": command(
    "host",
    none,
    z.object({
      worktrees: z
        .array(z.object({ checkoutId: CheckoutId, rev: Rev }))
        .min(1)
        .max(DISK_CLEAN_MAX),
    }),
    z.object({ inventory: LandInventory, freedBytes: Count }),
    "M4",
  ),
} as const;

export const diskQueries = {
  /** Every worktree Mythra made, largest first, with why it stays if it has to. */
  "disk.preview": query(z.object({}), z.object({ folders: z.array(DiskFolder) }), "M4"),
} as const;
