// Schema v1, part 3: settings, usage, budgets, devices, command receipts, the change log, imports
// and blob references. Conventions: v1-projects.ts.
export const V1_ENGINE = `
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  rev INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;

-- One row per usage report (usually one per turn). estimated_cost_usd NULL = unknown price.
CREATE TABLE usage_records (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  billing TEXT NOT NULL CHECK (billing IN ('subscription', 'apiKey', 'cloud', 'unknown')),
  project_id TEXT REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  thread_id TEXT REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  turn_id TEXT REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER,
  estimated_cost_usd REAL
) STRICT;
CREATE INDEX usage_records_day ON usage_records (day, provider, model);
CREATE INDEX usage_records_thread ON usage_records (thread_id);
CREATE INDEX usage_records_turn ON usage_records (turn_id);

CREATE TABLE budgets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('daily', 'monthly', 'thread')),
  thread_id TEXT REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  limit_usd REAL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'thread') = (thread_id IS NOT NULL))
) STRICT;

-- Paired phones and other machines [M6]. Only a hash of the token is stored.
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL CHECK (json_valid(scopes)),
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT
) STRICT;

-- protocol.md §4.1: keyed by (principal, cmd.id); kept 7 days (prune by applied_at).
-- change_seq is the last change the command wrote (or the log's position if it wrote none), so a
-- duplicate gets the same watermark back.
CREATE TABLE command_receipts (
  principal TEXT NOT NULL,
  command_id TEXT NOT NULL,
  method TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'rejected')),
  result TEXT NOT NULL CHECK (json_valid(result)),
  change_seq INTEGER NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (principal, command_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX command_receipts_applied ON command_receipts (applied_at);

-- The ordered change log. seq is global and never reused (AUTOINCREMENT), so watermarks
-- "<instanceId>.<seq>" only ever grow. body is the DeltaOp exactly as published.
CREATE TABLE changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  principal TEXT,
  command_id TEXT,
  op TEXT NOT NULL CHECK (op IN ('upsert', 'remove', 'text', 'output')),
  entity_type TEXT,
  entity_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body))
) STRICT;
CREATE INDEX changes_at ON changes (at);

-- 1.x imports (PLAN.md section 4): one row per run, and a map so a re-run doesn't duplicate.
CREATE TABLE imports (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('v1')),
  source_path TEXT NOT NULL,
  source_digest TEXT,
  state TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed', 'cancelled')),
  stats TEXT CHECK (stats IS NULL OR json_valid(stats)),
  error TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
) STRICT;

CREATE TABLE import_map (
  source_kind TEXT NOT NULL,
  source_key TEXT NOT NULL,
  import_id TEXT NOT NULL REFERENCES imports (id) DEFERRABLE INITIALLY DEFERRED,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  PRIMARY KEY (source_kind, source_key)
) STRICT, WITHOUT ROWID;

-- Digest-addressed files (large outputs, attachments, long item text). A blob is live while any
-- row references it; blobs.ts deletes unreferenced files after a grace period.
CREATE TABLE blob_refs (
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  owner_type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (digest, owner_type, owner_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX blob_refs_owner ON blob_refs (owner_type, owner_id);
`;
