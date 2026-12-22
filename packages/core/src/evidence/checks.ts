// Which checks Mythra runs for a task (lifecycle.md §9.1 and §9.4).
import type { CheckDefinition } from "@mythra/protocol";
import { parseDocs } from "../engine/rows.ts";
import { checkRunsFor } from "../lifecycle/check-run.ts";
import type { Store } from "../store/store.ts";

/** The approved checks that run after a task's turns and before Land; null: a task to come. */
export async function approvedChecks(
  store: Store,
  projectId: string,
  taskId: string | null,
): Promise<CheckDefinition[]> {
  const defs = parseDocs<CheckDefinition>(
    await store.all(
      "SELECT doc FROM check_definitions WHERE project_id = ? AND state = 'approved' ORDER BY id",
      [projectId],
    ),
  );
  return defs.filter((d) => d.kind === "candidate" && checkRunsFor(d, taskId));
}
