// Test helpers: a temp data dir and the minimum rows (project → task → thread) that items need.
// Worker-loadable (the crash child imports it), so Node built-ins and relative files only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Write } from "../messages.ts";

export function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mythra-store-"));
  // Retries: on Windows a just-killed worker or child can hold the database files for a moment,
  // and a failed delete would leave a folder in %TEMP% on every run.
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  };
}

const AT = "2026-12-19T10:00:00.000Z";

/** Inserts project, task and a root thread with the given suffix; returns the writes and the id. */
export function seedThreadWrites(suffix = "1"): { threadId: string; writes: Write[] } {
  const projectId = `prj_${suffix}`;
  const taskId = `tsk_${suffix}`;
  const threadId = `thr_${suffix}`;
  return {
    threadId,
    writes: [
      {
        sql: `INSERT INTO projects (id, host_id, path, kind, state, created_at, doc)
              VALUES (?, 'hst_1', ?, 'git', 'ready', ?, '{}')`,
        params: [projectId, `C:/p/${suffix}`, AT],
      },
      {
        sql: `INSERT INTO tasks (id, project_id, state, created_at, doc)
              VALUES (?, ?, 'open', ?, '{}')`,
        params: [taskId, projectId, AT],
      },
      {
        sql: `INSERT INTO threads (id, project_id, task_id, state, lineage_kind, root_thread_id,
                created_at, updated_at, doc)
              VALUES (?, ?, ?, 'open', 'root', ?, ?, ?, '{}')`,
        params: [threadId, projectId, taskId, threadId, AT, AT],
      },
    ],
  };
}

export function itemWrite(threadId: string, seq: number, text = `item ${seq}`): Write {
  return {
    sql: `INSERT INTO items (id, thread_id, seq, type, at, body) VALUES (?, ?, ?, 'assistant', ?, ?)`,
    params: [`itm_${threadId.slice(4)}x${seq}`, threadId, seq, AT, JSON.stringify({ text })],
    expectChanges: 1,
  };
}
