// What the Inbox knows of a thread beyond its state (engine/attention.ts). `finished`: the work that
// ended and that the user hasn't seen (a FinishedWork), null when there's none. `seen`: the Desk
// entries the user has seen, by their keys. A thread that finished before this version has no row, so
// an update doesn't fill the Inbox with old work.
export const V21_ATTENTION = `
CREATE TABLE thread_attention (
  thread_id TEXT PRIMARY KEY REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  finished TEXT CHECK (finished IS NULL OR json_valid(finished)),
  seen TEXT NOT NULL CHECK (json_valid(seen))
) STRICT;
CREATE INDEX thread_attention_finished ON thread_attention (thread_id) WHERE finished IS NOT NULL;
`;
