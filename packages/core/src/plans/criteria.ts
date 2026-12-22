// The default `CriteriaSeeder`: pins a plan item's statements the way a client does, with
// `criteria.pin` (protocol.md §4.3) as the user who sent the item. So plans know the wire API of done
// criteria and nothing else, and an engine built without them answers CAPABILITY_UNSUPPORTED, which
// ends it quietly.
import { randomUUID } from "node:crypto";
import type { Principal } from "@mythra/protocol";
import type { DispatchReply, Envelope } from "../engine/bus.ts";
import type { CriteriaSeeder } from "../engine/ports.ts";
import { loadTask } from "../engine/rows.ts";
import type { Store } from "../store/store.ts";

/** The task's revision moves while its worktree is set up, so a pin can lose that race. */
const TRIES = 8;

export function pinCriteria(
  store: Store,
  dispatch: (principal: Principal, envelope: Envelope) => Promise<DispatchReply>,
  log: (message: string, err?: unknown) => void,
): CriteriaSeeder {
  /** True once it's pinned; false when there's no point in going on. */
  const pin = async (principal: Principal, taskId: string, text: string): Promise<boolean> => {
    for (let n = 0; n < TRIES; n++) {
      const task = await loadTask(store, taskId);
      if (!task) return false;
      // Held back by a spending limit, the first message isn't in the timeline yet.
      const from = task.request.itemId;
      const sent = await store.get("SELECT 1 AS n FROM items WHERE id = ?", [from]);
      const r = await dispatch(principal, {
        method: "criteria.pin",
        params: {
          cmd: { id: randomUUID(), expectRev: task.rev },
          args: { taskId, kind: "statement", text, ...(sent ? { sourceItemId: from } : {}) },
        },
      });
      if (r.ok) return true;
      const { code } = r.error.data;
      if (code === "REVISION_CONFLICT") continue;
      if (code !== "CAPABILITY_UNSUPPORTED") log(`pinning criteria of ${taskId}`, r.error);
      return false;
    }
    log(`pinning criteria of ${taskId}: the task kept changing`);
    return false;
  };
  return {
    async seed({ principal, taskId, statements }) {
      try {
        for (const text of statements) if (!(await pin(principal, taskId, text))) return;
      } catch (err) {
        log(`pinning criteria of ${taskId}`, err);
      }
    },
  };
}
