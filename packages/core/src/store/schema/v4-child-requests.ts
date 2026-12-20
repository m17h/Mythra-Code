// Schema v4: a sub-agent's approvals and questions go to its parent agent (decisions/0006,
// subagents.md §3.5). One row per routed request; it rides the parent's wakes like a child result,
// so the one-open-wake rule covers results, follow-ups and requests together. The request itself
// stays a `requests` row on the child thread (claim-once, lifecycle.md §5). Conventions: v1-projects.ts.
export const V4_CHILD_REQUESTS = `
CREATE TABLE child_requests (
  request_id TEXT PRIMARY KEY REFERENCES requests (id) DEFERRABLE INITIALLY DEFERRED,
  parent_thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  child_thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  task_id TEXT NOT NULL REFERENCES delegated_tasks (id) DEFERRABLE INITIALLY DEFERRED,
  state TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'delivered', 'closed')),
  outcome TEXT CHECK (outcome IN ('answered', 'denied', 'expired')),
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 2000),
  wake_id TEXT REFERENCES parent_wakes (id) DEFERRABLE INITIALLY DEFERRED,
  delivered_run_id TEXT REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  deadline_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  CHECK ((state = 'closed') = (outcome IS NOT NULL)),
  CHECK ((state = 'delivered') <= (delivered_run_id IS NOT NULL))
) STRICT;
CREATE INDEX child_requests_parent ON child_requests (parent_thread_id, state);
CREATE INDEX child_requests_child ON child_requests (child_thread_id, state);

-- A wake now carries child tasks, follow-ups and child requests (any list may be empty, never all).
ALTER TABLE parent_wakes ADD COLUMN request_ids TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(request_ids));
`;
