// Schema v12 (PLAN M3.37): plan limits kept across restarts, and who paid for logged requests.
// - `provider_limits` keeps the last value each provider reported for each window, with the sign-in
//   it was read under, so a restart or a switch back to that sign-in shows it at once, with its age,
//   instead of nothing until the next read. `doc` is the protocol ProviderLimit.
// - A logged session learns its root (a Codex sub-agent's thread belongs to the session that
//   started it, so it bills like that session's Mythra turn) and who paid, where its log says
//   (Claude Code names the credential).
// - Every log's cursor is dropped, so the next scan reads each log again from the start and fills
//   those in. Every request has a fixed key, so nothing is counted twice.
export const V12_LIMITS_AND_BILLING = `
CREATE TABLE provider_limits (
  -- <provider>:<window>, the entity id.
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  -- The sign-in's fingerprint (a hash, never the account itself) the value was reported under.
  account TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;

ALTER TABLE usage_history_sessions ADD COLUMN root TEXT;
ALTER TABLE usage_history_sessions ADD COLUMN billing TEXT
  CHECK (billing IS NULL OR billing IN ('subscription', 'apiKey'));
CREATE INDEX usage_history_sessions_root ON usage_history_sessions (root) WHERE root IS NOT NULL;

DELETE FROM usage_history_files;
`;
