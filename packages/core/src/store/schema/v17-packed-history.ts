// Schema v17: a conversation's history takes less room, and reads the same (store/pack.ts).
//
// - `items`, `turns` and `receipts` get a packed form beside their JSON. A row is written as JSON, in
//   `body`; once it's a few minutes old, upkeep moves it to `packed` (engine/pack-history.ts), or puts
//   an empty blob there when packing wouldn't help. `doc` is computed from the two, so every query
//   stays as it was. Only writes name `body`: `insertRow` and `updateRows` do it for a `doc`.
//   Nothing is rewritten here: the shell waits 10 s for an engine to start, whatever its size.
// - An ended output's text moves out of its `outputs/<id>/` folder (features/output-archive.ts in the
//   engine): `digest` names it, and equal outputs share one copy, here when it's small and among the
//   blobs when it isn't.
const packed = (table: string) => `
ALTER TABLE ${table} RENAME COLUMN doc TO body;
ALTER TABLE ${table} ADD COLUMN packed BLOB;
ALTER TABLE ${table} ADD COLUMN doc TEXT GENERATED ALWAYS AS
  (CASE WHEN length(packed) > 0 THEN mythra_unpack(packed) ELSE body END) VIRTUAL;
CREATE INDEX ${table}_unpacked ON ${table} (${table === "items" ? "at" : "created_at"}) WHERE packed IS NULL;`;

export const V17_PACKED_HISTORY = `
${["items", "turns", "receipts"].map(packed).join("\n")}

ALTER TABLE outputs ADD COLUMN digest TEXT CHECK (digest IS NULL OR length(digest) = 64);
CREATE TABLE output_texts (
  digest TEXT PRIMARY KEY CHECK (length(digest) = 64),
  packed BLOB NOT NULL
) STRICT;
`;
