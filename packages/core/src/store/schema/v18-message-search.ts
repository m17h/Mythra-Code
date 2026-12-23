// Schema v18: the words of every conversation, to search (search/ in core).
//
// - `item_text` is an FTS5 index of what you wrote and what agents replied. It only keeps which messages
//   have a word (`detail=none`), a third of what it takes to keep where in them, and never the text,
//   which stays in `items` (packed when it's old). search/search.ts reads it there to rank and quote.
// - Its rowid is made of the thread's number here and the item's place in it (`TEXT_ROW` in
//   search/index-text.ts), so it needs no table of its own per message. An item's own rowid won't do:
//   packing moves it. A sub-agent's thread has no number, and so isn't searched.
// - `before_seq` is how far a thread from before this version is read: its items below it still have to
//   be added (search/fill.ts), and 0 means it's all there. Nothing is read here: the shell waits 10 s
//   for an engine to start, whatever its size.
export const V18_MESSAGE_SEARCH = `
CREATE TABLE search_threads (
  n INTEGER PRIMARY KEY,
  thread_id TEXT NOT NULL UNIQUE REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  before_seq INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX search_threads_unread ON search_threads (thread_id) WHERE before_seq > 0;
INSERT INTO search_threads (thread_id, before_seq)
  SELECT id, coalesce((SELECT max(seq) + 1 FROM items WHERE thread_id = threads.id), 0)
    FROM threads WHERE lineage_kind <> 'child' ORDER BY created_at;
CREATE TRIGGER threads_searched AFTER INSERT ON threads WHEN new.lineage_kind <> 'child' BEGIN
  INSERT INTO search_threads (thread_id) VALUES (new.id);
END;

CREATE VIRTUAL TABLE item_text USING fts5(
  text, content = '', contentless_delete = 1, detail = none,
  tokenize = 'unicode61 remove_diacritics 2'
);
`;
