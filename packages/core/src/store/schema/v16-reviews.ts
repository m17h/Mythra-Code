// Schema v16 (PLAN M4.7): second opinions and what they found (protocol.md §5.4a, §5.4b).
// - `review_runs` has one row per review, and at most one running per attempt (lifecycle.md §9.6).
// - `findings` are notes on an attempt's changes. A review's are written once, when it ends, and
//   name it in their `doc` (`reviewRunId`); the user's own (M4.5) go in the same table.
export const V16_REVIEWS = `
CREATE TABLE review_runs (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'cancelled')),
  started_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX review_runs_thread ON review_runs (thread_id, started_at);
CREATE UNIQUE INDEX review_runs_running ON review_runs (thread_id) WHERE status = 'running';

CREATE TABLE findings (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX findings_thread ON findings (thread_id, created_at);
`;
