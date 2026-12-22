// What the engine is doing right now, read from the store in one consistent state. The engine
// process uses it for idle exit (lifecycle.md E6), drain (E9) and the shell's tray Quit prompt
// (`GET /admin/status`). Counts only; nothing here is user content.
import type { Store } from "../store/store.ts";

export interface EngineActivity {
  /** Turns in `starting`, `running` or `stopping`: what drain(wait) waits for (E9). */
  runningTurns: number;
  /** Turns waiting in `queued` (for a lease, a provider or the dispatch gate). */
  queuedTurns: number;
  /** `open` requests whose turn is still live: a decision the user can still make. */
  openRequests: number;
  /** Check runs past `queued` and not yet ended. */
  runningChecks: number;
  queuedChecks: number;
  /** Run sessions that aren't terminal (awaiting approval, preparing, running, stopping). */
  runSessions: number;
  /** Terminal sessions opening or open. */
  terminals: number;
  /** Follow-ups waiting on a time (followups.md §4.1): the engine stays up to fire them. */
  followUpTimers: number;
  /** Lands still `checking` or `landing` (protocol.md §6 "Land"): a drain waits for them. */
  runningLands: number;
  /** Second opinions still running (lifecycle.md §9.6). */
  runningReviews: number;
}

const COUNTS = `SELECT
  (SELECT count(*) FROM turns WHERE status IN ('starting', 'running', 'stopping')) AS runningTurns,
  (SELECT count(*) FROM turns WHERE status = 'queued') AS queuedTurns,
  (SELECT count(*) FROM requests r JOIN turns t ON t.id = r.turn_id
     WHERE r.state = 'open' AND t.status IN ('starting', 'running', 'stopping')) AS openRequests,
  (SELECT count(*) FROM check_runs WHERE status IN ('preparing', 'running', 'verifying'))
    AS runningChecks,
  (SELECT count(*) FROM check_runs WHERE status = 'queued') AS queuedChecks,
  (SELECT count(*) FROM run_sessions
     WHERE status IN ('awaitingApproval', 'preparing', 'running', 'stopping')) AS runSessions,
  (SELECT count(*) FROM terminal_sessions WHERE status IN ('opening', 'open')) AS terminals,
  (SELECT count(*) FROM follow_ups WHERE status = 'waiting' AND condition = 'after_delay')
    AS followUpTimers,
  (SELECT count(*) FROM threads WHERE json_extract(doc, '$.land.state') IN ('checking', 'landing'))
    AS runningLands,
  (SELECT count(*) FROM review_runs WHERE status = 'running') AS runningReviews`;

export async function readActivity(store: Store): Promise<EngineActivity> {
  const row = await store.get<Record<keyof EngineActivity, number>>(COUNTS);
  const n = (k: keyof EngineActivity) => Number(row?.[k] ?? 0);
  return {
    runningTurns: n("runningTurns"),
    queuedTurns: n("queuedTurns"),
    openRequests: n("openRequests"),
    runningChecks: n("runningChecks"),
    queuedChecks: n("queuedChecks"),
    runSessions: n("runSessions"),
    terminals: n("terminals"),
    followUpTimers: n("followUpTimers"),
    runningLands: n("runningLands"),
    runningReviews: n("runningReviews"),
  };
}

/** Work that a drain waits for and that tray Quit warns about (E9). */
export function drainWork(a: EngineActivity): number {
  return a.runningTurns + a.runningChecks + a.runSessions + a.runningLands + a.runningReviews;
}

/** The idle condition minus clients (E6): nothing queued, running or waiting on a live decision. */
export function isIdle(a: EngineActivity): boolean {
  return (
    a.runningTurns + a.queuedTurns + a.openRequests + a.runningChecks + a.queuedChecks === 0 &&
    a.runSessions + a.terminals + a.followUpTimers + a.runningLands + a.runningReviews === 0
  );
}

export interface LiveWork {
  /** Turns a drain(stop) interrupts (T8/T14); `stopping` ones are already on their way. */
  turns: { threadId: string; turnId: string }[];
  runSessions: string[];
  checkRuns: string[];
  reviewRuns: string[];
}

/** The ids drain(stop) sends a stop or cancel to (lifecycle.md E8). */
export async function readLiveWork(store: Store): Promise<LiveWork> {
  const { results } = await store.read([
    { sql: "SELECT id, thread_id FROM turns WHERE status IN ('starting', 'running')" },
    {
      sql: `SELECT id FROM run_sessions
              WHERE status IN ('awaitingApproval', 'preparing', 'running')`,
    },
    { sql: "SELECT id FROM check_runs WHERE status IN ('queued', 'preparing', 'running')" },
    { sql: "SELECT id FROM review_runs WHERE status = 'running'" },
  ]);
  const ids = (rows: readonly Record<string, unknown>[] | undefined) =>
    (rows ?? []).map((r) => String(r.id));
  return {
    turns: (results[0] ?? []).map((r) => ({ threadId: String(r.thread_id), turnId: String(r.id) })),
    runSessions: ids(results[1]),
    checkRuns: ids(results[2]),
    reviewRuns: ids(results[3]),
  };
}
