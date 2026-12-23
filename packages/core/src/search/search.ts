// `messages.search`: the messages that have the words typed. The index says which ones do, and no more
// (schema v18), so the text of the likeliest is read to rank them, to see that a phrase really is one,
// and to quote. The likeliest are the newest, from the threads used last: whatever a word's number of
// matches, a search then reads a few hundred messages at most.
import {
  attemptTitle,
  MESSAGE_SEARCH_LIMITS,
  type MessageMatch,
  type MessageSearchResult,
  type Thread,
} from "@mythra/protocol";
import type { Store } from "../store/store.ts";
import { TEXT_ROW } from "./index-text.ts";
import { snippetOf } from "./snippet.ts";
import { marksOf, readQuery, type Term, wordsOf } from "./terms.ts";

interface Read {
  item_id: string;
  thread_id: string;
  seq: number;
  type: string;
  at: string;
  text: string;
  /** Messages with the words, in all the threads. */
  total: number;
}
interface Ranked extends Read {
  score: number;
}

/** Messages read to rank, and at most how many of them from one thread. */
const RANKED = 200;
const RANKED_PER_THREAD = 20;
/**
 * A phrase's words can be in many messages that don't have it, so more are read until enough do: so
 * many at a time, and in all.
 */
const PHRASE_STEP = 400;
const PHRASE_MOST = 4_000;

/** In the threads `threads.list` shows, the one used last first, each from its newest message. */
const SEARCH = `
  WITH listed AS MATERIALIZED (
      SELECT s.n, row_number() OVER (ORDER BY t.updated_at DESC) AS place
        FROM search_threads s JOIN threads t ON t.id = s.thread_id
        WHERE t.state <> 'archived' AND json_extract(t.doc, '$.removedAt') IS NULL),
    hits AS MATERIALIZED (
      SELECT l.n, l.place, f.rowid AS r FROM item_text f JOIN listed l ON l.n = f.rowid / ${TEXT_ROW}
        WHERE f.item_text MATCH :match),
    top AS MATERIALIZED (
      SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY place ORDER BY r DESC) AS nth FROM hits)
        WHERE nth <= :perThread ORDER BY place, r DESC LIMIT :limit OFFSET :offset)
  SELECT i.id AS item_id, i.thread_id, i.seq, i.type, i.at, json_extract(i.doc, '$.text') AS text,
      (SELECT count(*) FROM hits) AS total
    FROM top JOIN search_threads s ON s.n = top.n
      JOIN items i ON i.thread_id = s.thread_id AND i.seq = top.r % ${TEXT_ROW}
    ORDER BY top.place, top.r DESC`;

export async function searchMessages(
  store: Store,
  p: { query: string; limit?: number },
): Promise<MessageSearchResult> {
  const limit = p.limit ?? MESSAGE_SEARCH_LIMITS.defaultResults;
  const typed = readQuery(p.query);
  const unread = await store.get("SELECT 1 FROM search_threads WHERE before_seq > 0 LIMIT 1");
  const { found, total } = typed ? await find(store, typed, limit) : { found: [], total: 0 };
  const best = perThread(rank(found)).slice(0, limit);
  const docs = await store.all<{ id: string; doc: string }>(
    "SELECT id, doc FROM threads WHERE id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(best.map((f) => f.thread_id))],
  );
  const threads = new Map(docs.map((d) => [d.id, JSON.parse(d.doc) as Thread]));
  const matches = best.flatMap((f): MessageMatch[] => {
    const thread = threads.get(f.thread_id);
    if (!thread || !typed) return [];
    return [
      {
        threadId: thread.id,
        projectId: thread.projectId,
        threadTitle: attemptTitle(thread),
        itemId: f.item_id as MessageMatch["itemId"],
        seq: f.seq,
        role: f.type === "user" ? "user" : "agent",
        at: f.at,
        ...snippetOf(f.text, typed.terms),
      },
    ];
  });
  return { matches, more: Math.max(0, total - matches.length), reading: unread !== undefined };
}

/** The messages to choose from, the likeliest first, and how many there are in all. */
async function find(
  store: Store,
  typed: { match: string; terms: Term[] },
  limit: number,
): Promise<{ found: Ranked[]; total: number }> {
  const phrase = typed.terms.some((t) => t.words.length > 1);
  const step = phrase ? PHRASE_STEP : RANKED;
  const found: Ranked[] = [];
  for (let offset = 0; ; offset += step) {
    const rows = await store.all<Read>(SEARCH, {
      match: typed.match,
      perThread: phrase ? PHRASE_MOST : RANKED_PER_THREAD,
      limit: step,
      offset,
    });
    for (const row of rows) {
      const score = scoreOf(row.text, typed.terms);
      if (score !== null) found.push({ ...row, score });
    }
    if (!phrase) return { found, total: rows[0]?.total ?? 0 };
    const enough = perThread(found).length >= limit;
    if (rows.length < step || enough || offset + step >= PHRASE_MOST)
      return { found, total: found.length };
  }
}

const K1 = 1.2;
const B = 0.75;
/** Words of an ordinary message. */
const USUAL = 120;

/**
 * bm25, without its weight for rare words: every match has them all. A whole word counts for more
 * than the start of a longer one. Null when a phrase's words are there but not side by side.
 */
function scoreOf(text: string, terms: readonly Term[]): number | null {
  const words = wordsOf(text);
  let score = 0;
  for (const term of terms) {
    const marks = marksOf(words, term);
    if (marks.length === 0) return null;
    const times = marks.reduce((n, m) => n + (m.whole ? 1 : 0.5), 0);
    score += (times * (K1 + 1)) / (times + K1 * (1 - B + (B * words.length) / USUAL));
  }
  return score;
}

/** Best first. About as good is as good: then they stay as they came, the thread used last first. */
const rank = (found: readonly Ranked[]): Ranked[] => {
  const about = (f: Ranked) => Math.round(f.score * 5);
  return [...found].sort((a, b) => about(b) - about(a));
};

/** One long conversation can't fill the results. */
function perThread(found: readonly Ranked[]): Ranked[] {
  const n = new Map<string, number>();
  return found.filter((f) => {
    const nth = (n.get(f.thread_id) ?? 0) + 1;
    n.set(f.thread_id, nth);
    return nth <= MESSAGE_SEARCH_LIMITS.perThread;
  });
}
