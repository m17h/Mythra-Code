// Schema v16 (PLAN M4.7): second opinions (protocol.md §5.4b), one row per review and at most one
// running per attempt (lifecycle.md §9.6). What a review found is in `findings` (v15), each naming it
// in its `doc` (`reviewRunId`).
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
`;
