// What `usage.history` reads from the store: the index grouped by range group, provider, model and
// project; Mythra's own usage records the logs don't hold; and the names to show for projects.
import type { Store } from "@mythra/core";
import type { ProjectId } from "@mythra/protocol";
import type { history } from "@mythra/usage";

/** A Mythra usage record the indexed logs don't hold, as a one-request group. */
export interface MythraRow {
  readonly at: string;
  readonly provider: string;
  readonly model: string;
  readonly project: string | null;
  readonly requests: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWriteLong: number;
  readonly reasoning: number;
}

interface GroupRow {
  bucket: number;
  provider: string;
  model: string;
  project: string | null;
  requests: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cache_write_long: number;
  reasoning: number;
}

/** The index summed per group. The groups drive the loop, so each reads its range off the index. */
export async function readGroups(
  store: Store,
  buckets: readonly history.BucketSpan[],
): Promise<history.HistoryGroup[]> {
  const spans = JSON.stringify(buckets.map((b) => [b.start.getTime(), b.end.getTime()]));
  const rows = await store.all<GroupRow>(
    `SELECT b.key AS bucket, h.provider AS provider, h.model AS model, f.project AS project,
        count(*) AS requests, sum(h.input) AS input, sum(h.output) AS output,
        sum(h.cache_read) AS cache_read, sum(h.cache_write) AS cache_write,
        sum(h.cache_write_long) AS cache_write_long, sum(h.reasoning) AS reasoning
      FROM json_each(?) b
      CROSS JOIN usage_history h ON h.at >= (b.value ->> 0) AND h.at < (b.value ->> 1)
      LEFT JOIN usage_history_folders f ON f.id = h.folder_id
      GROUP BY b.key, h.provider, h.model, f.project`,
    [spans],
  );
  return rows.map((r) => ({
    bucket: r.bucket,
    provider: r.provider,
    model: r.model,
    project: r.project,
    requests: r.requests,
    input: r.input,
    output: r.output,
    cacheRead: r.cache_read,
    cacheWrite: r.cache_write,
    cacheWriteLong: r.cache_write_long,
    reasoning: r.reasoning,
  }));
}

interface RecordRow {
  at: string;
  provider: string;
  model: string;
  project: string | null;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  reasoning_tokens: number | null;
}

/**
 * Mythra's turns that no indexed log holds: their session never appeared in a log (a one-off
 * session that kept no history, CLAUDE-074, or a log deleted before it was read). A turn whose
 * session is in the logs is counted from there, once. Records follow `UsageTokens` (estimate.ts).
 */
export async function mythraOnly(store: Store): Promise<MythraRow[]> {
  const rows = await store.all<RecordRow>(
    `SELECT r.at, r.provider, r.model, p.path AS project, r.input_tokens, r.output_tokens,
        r.cached_input_tokens, r.reasoning_tokens
      FROM usage_records r
      LEFT JOIN turns t ON t.id = r.turn_id
      LEFT JOIN threads th ON th.id = r.thread_id
      LEFT JOIN projects p ON p.id = r.project_id
      WHERE NOT EXISTS (
        SELECT 1 FROM usage_history_sessions s
        WHERE s.session = coalesce(json_extract(t.doc, '$.runtime.sessionId'),
                                   json_extract(th.doc, '$.providerSession.sessionId')))`,
  );
  return rows.map((r) => ({
    at: r.at,
    provider: r.provider,
    model: r.model,
    project: r.project,
    requests: 1,
    input: r.input_tokens,
    output: r.output_tokens,
    cacheRead: r.cached_input_tokens,
    cacheWrite: 0,
    cacheWriteLong: 0,
    reasoning: Math.min(r.reasoning_tokens ?? 0, r.output_tokens),
  }));
}

const caseless = process.platform === "win32" || process.platform === "darwin";
/** A path as compared: one separator, no trailing one, and folded case where the disk ignores it. */
function pathKey(p: string): string {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return caseless ? s.toLowerCase() : s;
}

const lastSegment = (p: string) =>
  p
    .split(/[\\/]+/)
    .filter(Boolean)
    .pop() ?? p;

/**
 * Names for project keys: a Mythra project's when the key is its folder, inside it, or holds one of
 * its checkouts (a removed worktree's parent); otherwise the folder's own name.
 */
export async function projectNames(store: Store): Promise<(key: string) => history.ProjectName> {
  const { results } = await store.read([
    {
      sql: "SELECT id, path, json_extract(doc, '$.name') AS name FROM projects WHERE state <> 'removed'",
    },
    { sql: "SELECT project_id, path FROM checkouts" },
  ]);
  const projects = (results[0] ?? []) as { id: string; path: string; name: string }[];
  const checkouts = (results[1] ?? []) as { project_id: string; path: string }[];
  const byId = new Map(projects.map((p) => [p.id, p]));
  const places = [
    ...projects.map((p) => ({ path: pathKey(p.path), project: p })),
    ...checkouts.flatMap((c) => {
      const project = byId.get(c.project_id);
      return project ? [{ path: pathKey(c.path), project }] : [];
    }),
  ].sort((x, y) => y.path.length - x.path.length);
  const memo = new Map<string, history.ProjectName>();
  return (key) => {
    let name = memo.get(key);
    if (!name) {
      const k = pathKey(key);
      const hit =
        places.find((p) => k === p.path || k.startsWith(`${p.path}/`)) ??
        places.find((p) => p.path.startsWith(`${k}/`));
      name = hit
        ? { name: hit.project.name, projectId: hit.project.id as ProjectId }
        : { name: lastSegment(key), projectId: null };
      memo.set(key, name);
    }
    return name;
  };
}
