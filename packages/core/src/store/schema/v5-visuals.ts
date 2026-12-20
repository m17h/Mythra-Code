// Schema v5: visuals and images in the timeline (decisions/0007, PLAN M3.21). The items table's
// type CHECK gains 'visual' and 'image'; SQLite can't alter a CHECK, so the table is rebuilt with the
// same columns, rows, key and index (no other table references items). A blob reference now
// records the MIME type its owner stored it under, which `blob.read` reports. Conventions:
// v1-projects.ts.
export const V5_VISUALS = `
CREATE TABLE items_v5 (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  turn_id TEXT REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('user', 'assistant', 'reasoning', 'tool', 'request', 'report', 'notice',
                    'visual', 'image')),
  at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  UNIQUE (thread_id, seq)
) STRICT;
INSERT INTO items_v5 (id, thread_id, turn_id, seq, type, at, doc)
  SELECT id, thread_id, turn_id, seq, type, at, doc FROM items;
DROP TABLE items;
ALTER TABLE items_v5 RENAME TO items;
CREATE INDEX items_turn ON items (turn_id);

ALTER TABLE blob_refs ADD COLUMN mime TEXT CHECK (mime IS NULL OR length(mime) <= 255);
`;
