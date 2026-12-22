// Schema v15 (PLAN M4.5): findings, the notes on lines of an attempt's diff (protocol.md §5.4a).
// - `doc` is the protocol entity. `receipt_id` is the Receipt its lines are placed on; `resolved`
//   says whether it's still followed.
// - `anchor` is the lines as they were written about: their tree, file, numbers and text. It's
//   written once: every later place is worked out from it (lifecycle.md §9.5). Its trees are those
//   of a Receipt, which snapshot GC never removes.
export const V15_FINDINGS = `
CREATE TABLE findings (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id) DEFERRABLE INITIALLY DEFERRED,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  receipt_id TEXT NOT NULL REFERENCES receipts (id) DEFERRABLE INITIALLY DEFERRED,
  resolved INTEGER NOT NULL CHECK (resolved IN (0, 1)),
  created_at TEXT NOT NULL,
  anchor TEXT NOT NULL CHECK (json_valid(anchor)),
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX findings_thread ON findings (thread_id, created_at);
`;
