// What `usage.history` reads from the store: the index grouped by range group, provider, model and
// project, each request with who paid, its Mythra thread (M3.36) and its account (M3.38); Mythra's
// own usage records the logs don't hold; and the names to show for projects.
import type { Store } from "@mythra/core";
import type { Billing, ProjectId } from "@mythra/protocol";
import { history } from "@mythra/usage";

/** A Mythra usage record the indexed logs don't hold, as a one-request group. */
export interface MythraRow {
  readonly at: string;
  readonly provider: string;
  readonly model: string;
  readonly project: string | null;
  readonly billing: history.HistoryBilling;
  readonly thread: string | null;
  /** The account the turn ran on; null for the user's own sign-in. */
  readonly account: string | null;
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
  /** The logged session (usage_history_sessions.id) when Mythra ran turns in it. */
  session: number | null;
  /** The request's own time, in such a session whose turns differ in billing or thread. */
  split_at: number | null;
  /** Who paid, where the session's log names the credential (outside Mythra's turns). */
  logged: history.LoggedBilling | null;
  /** The account whose folder logged it (outside Mythra's turns); null for the user's own. */
  account: string | null;
  requests: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cache_write_long: number;
  reasoning: number;
}

/**
 * Mythra's turns per logged provider session, oldest first: a request in one of these sessions was
 * one of Mythra's runs, and its turn says who paid (the turn's own binding, as its usage record has
 * it) and which thread it was. A sub-agent's session gets the turns of the session that started it
 * (M3.37), so a key-billed turn's sub-agents count as the key. Only turns that started ran anything.
 * The turn's binding names its account (M3.38), so a conversation carried to another account counts
 * as the account each of its turns ran on.
 */
export async function sessionTurns(store: Store): Promise<Map<number, history.SessionTurn[]>> {
  const rows = await store.all<{
    session: number;
    thread: string;
    started: string;
    billing: Billing;
    account: string | null;
  }>(
    `WITH mt AS (
        SELECT t.thread_id AS thread, t.started_at AS started, t.seq AS seq,
          json_extract(t.doc, '$.binding.billing') AS billing,
          json_extract(t.doc, '$.binding.account') AS account,
          coalesce(json_extract(t.doc, '$.runtime.sessionId'),
                   json_extract(th.doc, '$.providerSession.sessionId')) AS sid
        FROM turns t
        JOIN threads th ON th.id = t.thread_id
        WHERE t.started_at IS NOT NULL)
      SELECT s.id AS session, mt.thread AS thread, mt.started AS started, mt.billing AS billing,
        mt.account AS account, mt.seq AS seq
        FROM mt JOIN usage_history_sessions s ON s.session = mt.sid
      UNION ALL
      SELECT s.id, mt.thread, mt.started, mt.billing, mt.account, mt.seq
        FROM mt JOIN usage_history_sessions s ON s.root = mt.sid
      ORDER BY session, started, seq`,
  );
  const out = new Map<number, history.SessionTurn[]>();
  for (const r of rows) {
    const turn = {
      start: Date.parse(r.started),
      billing: history.runBilling(r.billing),
      thread: r.thread,
      account: r.account,
    };
    const list = out.get(r.session);
    if (list) list.push(turn);
    else out.set(r.session, [turn]);
  }
  return out;
}

/**
 * The most requests one statement sums. The store does one thing at a time, so what agents write
 * meanwhile waits until the statement ends.
 */
const SLICE_REQUESTS = 10_000;

/**
 * One slice of the index, summed per group: Mythra's sessions, those whose turns differ, and the
 * spans to read, each `[bucket, from, to)`. The spans drive the loop, so each reads its range off
 * the index.
 */
const SUM_SLICE = `
  WITH mythra(id) AS (SELECT value FROM json_each(?)),
      split(id) AS (SELECT value FROM json_each(?))
    SELECT b.value ->> 0 AS bucket, h.provider AS provider, h.model AS model, f.project AS project,
      CASE WHEN h.session_id IN mythra THEN h.session_id END AS session,
      CASE WHEN h.session_id IN split THEN h.at END AS split_at,
      s.billing AS logged, h.account AS account, count(*) AS requests, sum(h.input) AS input,
      sum(h.output) AS output,
      sum(h.cache_read) AS cache_read, sum(h.cache_write) AS cache_write,
      sum(h.cache_write_long) AS cache_write_long, sum(h.reasoning) AS reasoning
    FROM json_each(?) b
    CROSS JOIN usage_history h ON h.at >= (b.value ->> 1) AND h.at < (b.value ->> 2)
    LEFT JOIN usage_history_folders f ON f.id = h.folder_id
    LEFT JOIN usage_history_sessions s ON s.id = h.session_id
    -- 1, 5 and 6: the bucket, session and split_at columns above.
    GROUP BY 1, h.provider, h.model, f.project, 5, 6, s.billing, h.account`;

/**
 * The index summed per group. Requests in a session Mythra ran turns in are grouped by that session
 * too, and by their own time where the session's turns differ, so each gets its turn's billing,
 * thread and account; every other request was logged outside Mythra: who paid is what its session's
 * log names, else billing.ts's default, and its account is the one whose folder logged it. The range
 * is read in slices, so a group can come back in parts, which `buildHistory` adds up.
 */
export async function readGroups(
  store: Store,
  buckets: readonly history.BucketSpan[],
  sessions: ReadonlyMap<number, readonly history.SessionTurn[]>,
  sliceRequests = SLICE_REQUESTS,
): Promise<history.HistoryGroup[]> {
  const mythra = [...sessions.keys()];
  const split = mythra.filter((id) => !history.uniform(sessions.get(id) ?? []));
  const rows: GroupRow[] = [];
  const end = buckets.at(-1)?.end.getTime() ?? 0;
  let from = buckets[0]?.start.getTime() ?? end;
  while (from < end) {
    const next = await store.get<{ at: number }>(
      "SELECT at FROM usage_history WHERE at >= ? AND at < ? ORDER BY at LIMIT 1 OFFSET ?",
      [from, end, sliceRequests],
    );
    // Always forward, also where more requests than a slice holds share one instant.
    const to = next ? Math.max(next.at, from + 1) : end;
    const spans = buckets
      .map((b, i) => [i, Math.max(b.start.getTime(), from), Math.min(b.end.getTime(), to)] as const)
      .filter(([, start, stop]) => start < stop);
    const params = [mythra, split, spans].map((p) => JSON.stringify(p));
    for (const row of await store.all<GroupRow>(SUM_SLICE, params)) rows.push(row);
    from = to;
  }
  return rows.map((r) => {
    const turns = r.session === null ? undefined : sessions.get(r.session);
    const turn = turns && (r.split_at === null ? turns[0] : history.turnAt(turns, r.split_at));
    return {
      bucket: r.bucket,
      provider: r.provider,
      model: r.model,
      project: r.project,
      billing: turn?.billing ?? r.logged ?? history.loggedBilling(r.provider),
      thread: turn?.thread ?? null,
      account: turn ? turn.account : r.account,
      requests: r.requests,
      input: r.input,
      output: r.output,
      cacheRead: r.cache_read,
      cacheWrite: r.cache_write,
      cacheWriteLong: r.cache_write_long,
      reasoning: r.reasoning,
    };
  });
}

interface RecordRow {
  at: string;
  provider: string;
  model: string;
  project: string | null;
  billing: Billing;
  thread_id: string | null;
  account: string | null;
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
    `SELECT r.at, r.provider, r.model, p.path AS project, r.billing, r.thread_id,
        json_extract(t.doc, '$.binding.account') AS account, r.input_tokens,
        r.output_tokens, r.cached_input_tokens, r.reasoning_tokens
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
    billing: history.runBilling(r.billing),
    thread: r.thread_id,
    account: r.account,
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
