// Schema v1, part 1: projects, trust, checkouts and leases, snapshots, checks, Run and terminals.
//
// Conventions for every v1 table (see also v1-threads.ts and v1-engine.ts):
// - `doc` holds the full entity exactly as its @mythra/protocol Zod schema shapes it. The other
//   columns are copies of the fields that constraints, indexes and recovery queries need; the domain
//   layer writes both from the same entity object in the same statement.
// - Columns use snake_case; enum values in CHECKs use the wire spelling, except delegated_tasks and
//   parent_wakes, which follow subagents.md §3 (snake_case values).
// - Foreign keys are DEFERRABLE INITIALLY DEFERRED, so one command can insert rows in any order.
// - Tables are STRICT. Booleans are INTEGER 0/1. Times are ISO-8601 TEXT.
export const V1_PROJECTS = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  host_id TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('git', 'folder')),
  state TEXT NOT NULL CHECK (state IN ('ready', 'missing', 'removed')),
  created_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE UNIQUE INDEX projects_live_path ON projects (host_id, path) WHERE state <> 'removed';

-- Trust is per project per host and never copied from 1.x (product.md).
CREATE TABLE project_trust (
  project_id TEXT PRIMARY KEY REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  trusted INTEGER NOT NULL CHECK (trusted IN (0, 1)),
  decided_at TEXT NOT NULL,
  decided_by TEXT NOT NULL
) STRICT;

CREATE TABLE checkouts (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  project_id TEXT NOT NULL REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  kind TEXT NOT NULL CHECK (kind IN ('worktree', 'projectFolder', 'conversationOnly')),
  path TEXT NOT NULL,
  identity TEXT NOT NULL,
  setup TEXT NOT NULL CHECK (setup IN ('none', 'pending', 'running', 'done', 'failed')),
  created_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX checkouts_project ON checkouts (project_id);
CREATE INDEX checkouts_identity ON checkouts (identity);

-- One lease per checkout identity (resolved real path + volume/file id), so two checkout rows that
-- alias one folder share it: the primary key is I-L1 (lifecycle.md §6). The writer's process is
-- recorded so recovery can verify it (pid + start time + exe path) before quarantining (L7).
CREATE TABLE checkout_leases (
  identity TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL CHECK (state IN ('free', 'held', 'quarantined')),
  writer_kind TEXT CHECK (writer_kind IN ('turnGroup', 'checkRun', 'gitOp')),
  writer_ref TEXT,
  members INTEGER NOT NULL DEFAULT 0 CHECK (members >= 0),
  shared_run_sessions INTEGER NOT NULL DEFAULT 0 CHECK (shared_run_sessions >= 0),
  shared_terminals INTEGER NOT NULL DEFAULT 0 CHECK (shared_terminals >= 0),
  process_pid INTEGER,
  process_started_at TEXT,
  process_exe TEXT,
  quarantined_since TEXT,
  updated_at TEXT NOT NULL,
  CHECK ((state = 'held') = (writer_kind IS NOT NULL AND writer_ref IS NOT NULL)),
  CHECK ((state = 'quarantined') = (quarantined_since IS NOT NULL))
) STRICT;

CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,
  checkout_id TEXT NOT NULL REFERENCES checkouts (id) DEFERRABLE INITIALLY DEFERRED,
  kind TEXT NOT NULL
    CHECK (kind IN ('base', 'turnStart', 'turnEnd', 'checkBefore', 'checkAfter', 'handoff')),
  head TEXT NOT NULL,
  tree TEXT NOT NULL,
  captured_at TEXT NOT NULL
) STRICT;
CREATE INDEX snapshots_checkout ON snapshots (checkout_id, captured_at);

CREATE TABLE check_definitions (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  project_id TEXT NOT NULL REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('approved', 'needsReapproval', 'disabled')),
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX check_definitions_project ON check_definitions (project_id);

CREATE TABLE check_runs (
  id TEXT PRIMARY KEY,
  check_id TEXT NOT NULL REFERENCES check_definitions (id) DEFERRABLE INITIALLY DEFERRED,
  check_version INTEGER NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  turn_id TEXT REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  status TEXT NOT NULL CHECK (status IN ('queued', 'preparing', 'running', 'verifying', 'passed',
    'failed', 'errored', 'timedOut', 'cancelled')),
  output_id TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX check_runs_thread ON check_runs (thread_id, started_at);
CREATE INDEX check_runs_check ON check_runs (check_id);
CREATE INDEX check_runs_live ON check_runs (status)
  WHERE status IN ('queued', 'preparing', 'running', 'verifying');

CREATE TABLE run_configs (
  project_id TEXT PRIMARY KEY REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  updated_at TEXT
) STRICT;

CREATE TABLE run_finds (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  status TEXT NOT NULL CHECK (status IN ('finding', 'suggested', 'failed', 'dismissed')),
  created_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX run_finds_project ON run_finds (project_id, created_at);

CREATE TABLE run_sessions (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  checkout_id TEXT NOT NULL REFERENCES checkouts (id) DEFERRABLE INITIALLY DEFERRED,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  status TEXT NOT NULL CHECK (status IN ('awaitingApproval', 'preparing', 'running', 'stopping',
    'exited', 'failed', 'lost')),
  output_id TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX run_sessions_checkout ON run_sessions (checkout_id, started_at);
CREATE INDEX run_sessions_thread ON run_sessions (thread_id);
CREATE INDEX run_sessions_live ON run_sessions (status)
  WHERE status IN ('awaitingApproval', 'preparing', 'running', 'stopping');

CREATE TABLE terminal_sessions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  checkout_id TEXT REFERENCES checkouts (id) DEFERRABLE INITIALLY DEFERRED,
  status TEXT NOT NULL CHECK (status IN ('opening', 'open', 'exited', 'closed')),
  output_id TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX terminal_sessions_thread ON terminal_sessions (thread_id, status);

-- Process output (Run, terminals, checks, tools). The bytes live in files under the data dir; this
-- row is the OutputInfo bookkeeping (protocol.md §5.8).
CREATE TABLE outputs (
  id TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('runSession', 'terminal', 'checkRun', 'tool')),
  source_id TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  retained_from INTEGER NOT NULL DEFAULT 0,
  ended INTEGER NOT NULL DEFAULT 0 CHECK (ended IN (0, 1)),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX outputs_source ON outputs (source_kind, source_id);
`;
