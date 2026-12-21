// The usage history (decisions/0012): every request Claude Code and Codex logged on this computer,
// read incrementally off the engine's thread, priced by token kind. The engine stores the rows and
// asks `buildHistory` for the answer. events, claude-log, codex-log, lines, scan-file, discover and
// worker load in a worker thread, so they use Node built-ins and relative imports only.
export {
  type HistoryBilling,
  loggedBilling,
  outsideBilling,
  runBilling,
  type SessionTurn,
  turnAt,
  uniform,
} from "./billing.ts";
export { type CodexState, codexProvider } from "./codex-log.ts";
export { defaultRoots, guessProject, type LogFile, type LogRoots, projectOf } from "./discover.ts";
export type { LogFamily, LoggedBilling, SessionFacts, UsageEvent } from "./events.ts";
export { type BucketSpan, bucketOf, historyBuckets, historyPeriod, MAX_BUCKETS } from "./range.ts";
export {
  buildHistory,
  type HistoryGroup,
  type HistoryInput,
  historyPrice,
  type ProjectName,
} from "./report.ts";
export type { FileCursor } from "./scan-file.ts";
export type { HistoryRow, ScannedFile, ScanReply, ScanRequest } from "./worker.ts";

/** The scan worker's entry, for `new Worker()`; the desktop bundle ships its own copy. */
export const HISTORY_WORKER_URL = new URL("./worker.ts", import.meta.url);
