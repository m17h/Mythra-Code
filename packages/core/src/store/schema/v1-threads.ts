// Schema v1, part 2: tasks, criteria, threads (with lineage), turns, the item timeline, requests,
// queue entries, receipts, drafts, delegated_tasks and parent_wakes. Conventions: v1-projects.ts.
export const V1_THREADS = `
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  project_id TEXT NOT NULL REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'delegated')),
  state TEXT NOT NULL CHECK (state IN ('open', 'kept', 'abandoned', 'archived')),
  parent_child_task_id TEXT REFERENCES delegated_tasks (id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX tasks_project ON tasks (project_id, created_at);

CREATE TABLE criteria (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  task_id TEXT NOT NULL REFERENCES tasks (id) DEFERRABLE INITIALLY DEFERRED,
  kind TEXT NOT NULL CHECK (kind IN ('statement', 'command', 'manual')),
  version INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1)),
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX criteria_task ON criteria (task_id);

-- Lineage columns follow subagents.md §3.1; lineage_kind mirrors Thread.lineage.kind.
CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  project_id TEXT NOT NULL REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  task_id TEXT NOT NULL REFERENCES tasks (id) DEFERRABLE INITIALLY DEFERRED,
  checkout_id TEXT REFERENCES checkouts (id) DEFERRABLE INITIALLY DEFERRED,
  state TEXT NOT NULL CHECK (state IN ('open', 'handedOff', 'archived')),
  lineage_kind TEXT NOT NULL CHECK (lineage_kind IN ('root', 'sibling', 'handoff', 'child')),
  parent_thread_id TEXT REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  root_thread_id TEXT NOT NULL,
  relationship TEXT CHECK (relationship IN ('delegated', 'native')),
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth >= 0),
  origin_task_id TEXT REFERENCES delegated_tasks (id) DEFERRABLE INITIALLY DEFERRED,
  active_turn_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  CHECK ((parent_thread_id IS NULL) = (depth = 0)),
  CHECK (parent_thread_id IS NOT NULL OR root_thread_id = id)
) STRICT;
CREATE INDEX threads_parent ON threads (parent_thread_id);
CREATE INDEX threads_root ON threads (root_thread_id);
CREATE INDEX threads_task ON threads (task_id);
CREATE INDEX threads_project ON threads (project_id, updated_at);

CREATE TABLE turns (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  seq INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'starting', 'running', 'stopping', 'completed',
    'failed', 'interrupted', 'cancelled', 'unresolved', 'abandoned')),
  delivery TEXT NOT NULL CHECK (delivery IN ('notSent', 'inFlight', 'accepted', 'unknown')),
  origin TEXT NOT NULL CHECK (origin IN ('user', 'queue', 'handoff', 'requestChanges', 'delegated',
    'childWake', 'retry', 'runFind')),
  runtime_generation INTEGER NOT NULL DEFAULT 0,
  queue_entry_id TEXT,
  retry_of TEXT REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  UNIQUE (thread_id, seq)
) STRICT;
-- I-T1: at most one non-terminal turn per thread.
CREATE UNIQUE INDEX turns_one_active ON turns (thread_id)
  WHERE status IN ('queued', 'starting', 'running', 'stopping', 'unresolved');
CREATE INDEX turns_live ON turns (status)
  WHERE status IN ('queued', 'starting', 'running', 'stopping', 'unresolved');

-- The timeline. (thread_id, seq) is both the order and the paging key for thread.items.
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  turn_id TEXT REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('user', 'assistant', 'reasoning', 'tool', 'request', 'report', 'notice')),
  at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  UNIQUE (thread_id, seq)
) STRICT;
CREATE INDEX items_turn ON items (turn_id);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  turn_id TEXT NOT NULL REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  runtime_generation INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('approval', 'question', 'childLaunch', 'runControl')),
  state TEXT NOT NULL CHECK (state IN ('open', 'claimed', 'answered', 'undelivered', 'expired')),
  claimed_by TEXT,
  claimed_at TEXT,
  created_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  -- I-R1/I-R2: a claim exists exactly when the request was claimed (expiry only happens from open).
  CHECK ((state IN ('claimed', 'answered', 'undelivered')) = (claimed_by IS NOT NULL))
) STRICT;
CREATE INDEX requests_thread ON requests (thread_id, state);
CREATE INDEX requests_live ON requests (state) WHERE state IN ('open', 'claimed');

CREATE TABLE queue_entries (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  state TEXT NOT NULL
    CHECK (state IN ('pending', 'held', 'dispatching', 'dispatched', 'removed')),
  dispatched_turn_id TEXT REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX queue_entries_thread ON queue_entries (thread_id, position);
-- I-Q4: at most one entry per thread is dispatching.
CREATE UNIQUE INDEX queue_one_dispatching ON queue_entries (thread_id) WHERE state = 'dispatching';

CREATE TABLE receipts (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  task_id TEXT NOT NULL REFERENCES tasks (id) DEFERRABLE INITIALLY DEFERRED,
  turn_id TEXT NOT NULL UNIQUE REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'interrupted', 'failed')),
  created_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX receipts_thread ON receipts (thread_id, created_at);
CREATE INDEX receipts_task ON receipts (task_id, created_at);

-- Drafts live in the engine so they survive reloads and follow Morgan across devices.
CREATE TABLE drafts (
  thread_id TEXT PRIMARY KEY REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  draft_rev INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;

-- subagents.md §3.2, column for column, plus the ChildTask fields that spec leaves implicit
-- (rev, root_thread_id, depth, launch_request_id, result_truncated, usage_json).
-- parent_run_id holds the parent's TurnId (a "run" is a turn in product terms).
CREATE TABLE delegated_tasks (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  command_id TEXT NOT NULL UNIQUE,
  parent_thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  parent_run_id TEXT NOT NULL REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  root_thread_id TEXT NOT NULL,
  depth INTEGER NOT NULL CHECK (depth >= 1),
  child_thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  follow_up_of TEXT REFERENCES delegated_tasks (id) DEFERRABLE INITIALLY DEFERRED,
  title TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('implementation', 'research', 'review', 'test', 'general')),
  prompt_digest TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  effort TEXT,
  executed_model TEXT,
  isolation TEXT NOT NULL CHECK (isolation IN ('shared', 'worktree')),
  base_kind TEXT CHECK (base_kind IN ('snapshot', 'head')),
  base_ref TEXT,
  checkout_path TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('readOnly', 'ask', 'autoEdit', 'full')),
  ceiling_at_launch TEXT NOT NULL CHECK (ceiling_at_launch IN ('readOnly', 'ask', 'autoEdit', 'full')),
  billing_source TEXT NOT NULL,
  billing_label TEXT NOT NULL,
  launch_approval TEXT NOT NULL
    CHECK (launch_approval IN ('not_required', 'pending', 'approved', 'denied')),
  launch_request_id TEXT REFERENCES requests (id) DEFERRABLE INITIALLY DEFERRED,
  status TEXT NOT NULL CHECK (status IN ('awaiting_launch_approval', 'queued', 'starting',
    'running', 'waiting_children', 'blocked', 'completed', 'failed', 'cancelled', 'interrupted',
    'launch_denied')),
  stop_cause TEXT CHECK (stop_cause IN ('tool_cancel', 'user_stop', 'cascade', 'parent_gone',
    'engine_restart', 'launch_failed')),
  result_source TEXT CHECK (result_source IN ('report', 'last_message', 'failure')),
  result_summary TEXT CHECK (length(CAST(result_summary AS BLOB)) <= 65536),
  result_blob TEXT,
  result_truncated INTEGER NOT NULL DEFAULT 0 CHECK (result_truncated IN (0, 1)),
  report_json TEXT CHECK (report_json IS NULL OR json_valid(report_json)),
  receipt_id TEXT REFERENCES receipts (id) DEFERRABLE INITIALLY DEFERRED,
  usage_json TEXT CHECK (usage_json IS NULL OR json_valid(usage_json)),
  wake_policy TEXT NOT NULL DEFAULT 'always' CHECK (wake_policy IN ('always', 'when_idle')),
  delivery TEXT NOT NULL DEFAULT 'none' CHECK (delivery IN ('none', 'pending', 'claimed',
    'delivered', 'acknowledged', 'disposed')),
  wake_id TEXT REFERENCES parent_wakes (id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT
) STRICT;
CREATE INDEX delegated_tasks_parent ON delegated_tasks (parent_thread_id, status);
CREATE INDEX delegated_tasks_child ON delegated_tasks (child_thread_id);
CREATE INDEX delegated_tasks_root ON delegated_tasks (root_thread_id);

-- subagents.md §3.3. The partial unique index IS the one-open-wake rule.
CREATE TABLE parent_wakes (
  id TEXT PRIMARY KEY,
  parent_thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  generation INTEGER NOT NULL,
  task_ids TEXT NOT NULL CHECK (json_valid(task_ids)),
  state TEXT NOT NULL CHECK (state IN ('planned', 'dispatched', 'accepted', 'delivery_unknown',
    'superseded', 'held')),
  run_id TEXT REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  via TEXT NOT NULL CHECK (via IN ('steer', 'new_run')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (parent_thread_id, generation)
) STRICT;
CREATE UNIQUE INDEX parent_wakes_one_open ON parent_wakes (parent_thread_id)
  WHERE state IN ('planned', 'dispatched');
`;
