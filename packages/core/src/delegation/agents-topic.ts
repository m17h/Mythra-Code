// The `agents` topic (M3.12): every sub-agent at work across all threads, for the Agents panel and
// its toolbar count, which must cover threads this window isn't subscribed to. Read-only.
//
// It holds the non-terminal tasks, plus the finished ones from each parent's latest launching turn
// while that parent is busy or still has agents at work (so a group's finished agents stay, folded,
// until its thread lands), with their parent and child threads. Its interest is "agents" (every task
// change) and each of those threads, so their activity and titles stay live; the topic's entity
// types keep everything else of theirs out.
import type { ChildTask, Thread } from "@mythra/protocol";
import { parseDocs } from "../engine/rows.ts";
import type { Store } from "../store/store.ts";
import { fromRow, TERMINAL_SQL, toChildTask } from "./tasks.ts";

const SHOWN = `SELECT * FROM delegated_tasks d WHERE d.status NOT IN ${TERMINAL_SQL}
  OR (d.parent_run_id = (SELECT d2.parent_run_id FROM delegated_tasks d2
        WHERE d2.parent_thread_id = d.parent_thread_id ORDER BY d2.created_at DESC, d2.rowid DESC LIMIT 1)
      AND (EXISTS (SELECT 1 FROM threads t WHERE t.id = d.parent_thread_id
          AND json_extract(t.doc, '$.activity') != 'idle')
        OR EXISTS (SELECT 1 FROM delegated_tasks d3 WHERE d3.parent_thread_id = d.parent_thread_id
          AND d3.status NOT IN ${TERMINAL_SQL})))`;

export interface AgentsRead {
  snapshot: { children: ChildTask[]; threads: Thread[] };
  watermark: string;
  interest: string[];
}

export async function readAgents(store: Store): Promise<AgentsRead> {
  const { watermark, results } = await store.read([
    { sql: `${SHOWN} ORDER BY d.created_at, d.rowid` },
    {
      sql: `SELECT doc FROM threads WHERE id IN (SELECT parent_thread_id FROM (${SHOWN}))
              OR id IN (SELECT child_thread_id FROM (${SHOWN}))`,
    },
  ]);
  const children = (results[0] ?? []).map((r) => toChildTask(fromRow(r)));
  const threads = parseDocs<Thread>(results[1] ?? []);
  return {
    snapshot: { children, threads },
    watermark,
    interest: ["agents", ...threads.map((t) => `thread:${t.id}`)],
  };
}
