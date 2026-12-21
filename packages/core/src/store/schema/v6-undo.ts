// Schema v6: Undo this turn (decisions/0010, PLAN M3.28). Before undo restores any file, it pins
// what the checkout held as a snapshot of kind 'undo', which Redo puts back. The snapshots table's
// kind CHECK gains 'undo'; SQLite can't alter a CHECK, so the table is rebuilt with the same
// columns, rows, key and index (no other table references snapshots). Conventions: v1-projects.ts.
export const V6_UNDO = `
CREATE TABLE snapshots_v6 (
  id TEXT PRIMARY KEY,
  checkout_id TEXT NOT NULL REFERENCES checkouts (id) DEFERRABLE INITIALLY DEFERRED,
  kind TEXT NOT NULL
    CHECK (kind IN ('base', 'turnStart', 'turnEnd', 'checkBefore', 'checkAfter', 'handoff',
                    'undo')),
  head TEXT NOT NULL,
  tree TEXT NOT NULL,
  captured_at TEXT NOT NULL
) STRICT;
INSERT INTO snapshots_v6 (id, checkout_id, kind, head, tree, captured_at)
  SELECT id, checkout_id, kind, head, tree, captured_at FROM snapshots;
DROP TABLE snapshots;
ALTER TABLE snapshots_v6 RENAME TO snapshots;
CREATE INDEX snapshots_checkout ON snapshots (checkout_id, captured_at);
`;
