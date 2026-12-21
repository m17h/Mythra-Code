// Engine start (lifecycle.md §10.4): a Land still `checking` or `landing` was cut short. Its Git-op
// leases were freed with the others (recovery.ts); here it becomes `interrupted`, and a push or pull
// request it had only started (`intent`) becomes `unknown`. Nothing is retried: `land.refresh`
// looks the push and the pull request up when the user asks, and Land can be started again.
import type { ThreadId } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { ACTIVE_LAND } from "./facts.ts";
import { landNotice, patchLand } from "./record.ts";
import { landWords } from "./words.ts";

export async function recoverLands(core: EngineCore): Promise<void> {
  const rows = await core.store.all<{ id: ThreadId }>(
    `SELECT id FROM threads WHERE json_extract(doc, '$.land.state') IN ('checking', 'landing')`,
  );
  for (const { id } of rows) {
    await core
      .actor(id)
      .step((s) => {
        const land = s.thread.land;
        if (!land || !ACTIVE_LAND.has(land.state)) return;
        const push =
          land.push?.state === "intent" ? { ...land.push, state: "unknown" as const } : land.push;
        const pr =
          land.pr?.state === "intent" ? { ...land.pr, state: "unknown" as const } : land.pr;
        const error = landWords.interrupted;
        patchLand(s, land.id, { state: "interrupted", step: null, push, pr, error });
        landNotice(s, landWords.interrupted);
      })
      .catch((err) => core.log(`recovering the Land of ${id} failed`, err));
  }
}
