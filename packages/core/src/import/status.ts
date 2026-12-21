// The import's record and report (protocol.md §5.3c): each run is a row of `imports` (schema v1),
// its report in `stats`; what is imported now is counted from the rows that carry `importedFrom`,
// so what the user removed since (§5.3b) no longer counts.
import { existsSync } from "node:fs";
import { v1DbPath } from "@mythra/import-v1";
import type { HostId, OldDataCounts, OldDataRun, OldDataStatus } from "@mythra/protocol";
import { insertRow, updateRows } from "../store/sql.ts";
import type { Store } from "../store/store.ts";

/** A run that was going on when the engine stopped. */
export const INTERRUPTED = "interrupted";

export const ZERO: OldDataCounts = { projects: 0, chats: 0, threads: 0 };

export type RunReport = Omit<OldDataRun, "startedAt" | "endedAt" | "outcome" | "error">;

export const emptyReport = (): RunReport => ({
  added: { ...ZERO },
  skipped: [],
  withoutHistory: 0,
  historyUnreadable: 0,
  leftBehind: [],
});

interface ImportRow {
  state: "running" | "done" | "failed" | "cancelled";
  stats: string | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
}

export function startRow(id: string, sourcePath: string, at: string) {
  return insertRow("imports", {
    id,
    source: "v1",
    source_path: sourcePath,
    state: "running",
    stats: JSON.stringify(emptyReport()),
    started_at: at,
  });
}

export function endRow(
  id: string,
  at: string,
  end: { state: "done" | "failed"; report: RunReport; error?: string },
) {
  return updateRows(
    "imports",
    { state: end.state, stats: JSON.stringify(end.report), error: end.error ?? null, ended_at: at },
    { id },
    1,
  );
}

/** Whether an import from 1.x has ever started on this engine (the first run happens once). */
export async function hasRun(store: Store): Promise<boolean> {
  return (await store.get("SELECT 1 AS ok FROM imports WHERE source = 'v1' LIMIT 1")) !== undefined;
}

/** A run left `running` by a stop or crash ends as interrupted; nothing restarts it by itself. */
export async function markInterrupted(store: Store, at: string): Promise<void> {
  await store.transact({
    writes: [
      {
        sql: "UPDATE imports SET state = 'failed', error = ?, ended_at = ? WHERE source = 'v1' AND state = 'running'",
        params: [INTERRUPTED, at],
      },
    ],
  });
}

async function importedCounts(store: Store): Promise<OldDataCounts> {
  const projects = await store.get<{ n: number }>(
    `SELECT count(*) AS n FROM projects
       WHERE json_extract(doc, '$.importedFrom') IS NOT NULL AND state <> 'removed'`,
  );
  const threads = await store.all<{ chat: number; n: number }>(
    `SELECT p.builtin IS 'chats' AS chat, count(*) AS n FROM threads t
       JOIN projects p ON p.id = t.project_id
       WHERE json_extract(t.doc, '$.importedFrom') IS NOT NULL
         AND json_extract(t.doc, '$.removedAt') IS NULL
       GROUP BY chat`,
  );
  const n = (chat: number) => Number(threads.find((r) => Number(r.chat) === chat)?.n ?? 0);
  return { projects: Number(projects?.n ?? 0), chats: n(1), threads: n(0) };
}

function runOf(row: ImportRow | undefined, live: RunReport | null): OldDataRun | null {
  if (!row) return null;
  let report = emptyReport();
  try {
    report = { ...report, ...(JSON.parse(row.stats ?? "{}") as Partial<RunReport>) };
  } catch {}
  const outcome =
    row.state === "running"
      ? "running"
      : row.state === "done"
        ? "done"
        : row.error === INTERRUPTED || row.state === "cancelled"
          ? "interrupted"
          : "failed";
  return {
    ...(row.state === "running" && live ? live : report),
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    outcome,
    error: outcome === "failed" ? row.error : null,
  };
}

/** The status the `oldData` topic carries; `live` is the report of a run going on now. */
export async function readStatus(
  store: Store,
  hostId: HostId,
  folder: string,
  live: RunReport | null,
): Promise<OldDataStatus> {
  const row = await store.get<ImportRow>(
    `SELECT state, stats, error, started_at AS startedAt, ended_at AS endedAt FROM imports
       WHERE source = 'v1' ORDER BY started_at DESC, rowid DESC LIMIT 1`,
  );
  return {
    hostId,
    folder,
    found: existsSync(v1DbPath(folder)),
    running: live !== null,
    imported: await importedCounts(store),
    lastRun: runOf(row, live),
  };
}
