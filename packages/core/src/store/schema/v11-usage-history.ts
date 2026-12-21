// Schema v11: the usage history (decisions/0012, PLAN M3.35). One row per request a provider
// program logged on this computer, keyed by a hash of the request's own ids, so a request read
// twice (a resumed session, a re-read file) is one row. Counts, model, time, folder and session
// only: never any message content. Rows stay when the logs they came from are deleted.
export const V11_USAGE_HISTORY = `
CREATE TABLE usage_history_folders (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  -- The checkout the folder belongs to (a worktree's main checkout), resolved once.
  project TEXT NOT NULL
) STRICT;

-- Provider session and thread ids seen in the logs: Mythra's own turns in these sessions are
-- already counted from the logs, so the history leaves their usage_records out.
CREATE TABLE usage_history_sessions (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE usage_history (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  folder_id INTEGER,
  session_id INTEGER,
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  cache_write_long INTEGER NOT NULL DEFAULT 0,
  reasoning INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX usage_history_at ON usage_history (at);

-- Where each log was read up to (size, time, offset, a hash before it, the parser's state).
CREATE TABLE usage_history_files (
  path TEXT PRIMARY KEY,
  family TEXT NOT NULL CHECK (family IN ('claude-code', 'codex')),
  cursor TEXT NOT NULL CHECK (json_valid(cursor))
) STRICT;
`;
