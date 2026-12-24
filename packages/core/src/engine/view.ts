// One actor step's view of a thread, and the step that changes it. A step reads the thread from one
// consistent snapshot, mutates a copy, and turns the difference into one transaction: aggregates
// written once each with a revision compare-and-set, the derived activity, and the Desk delta.
import type {
  Checkout,
  CheckRun,
  FinishedWork,
  HostId,
  IdKind,
  IdOf,
  Item,
  ItemId,
  Project,
  QueueEntry,
  Receipt,
  Request,
  Thread,
  Turn,
  TurnId,
  TurnStatus,
} from "@mythra/protocol";
import { deriveActivity } from "../lifecycle/activity.ts";
import { indexText } from "../search/index-text.ts";
import type { Store } from "../store/store.ts";
import {
  type Attention,
  attentionRead,
  attentionWrite,
  NO_ATTENTION,
  parseAttention,
  threadSeen,
  workBegan,
  workEnded,
} from "./attention.ts";
import { deskEntriesFor } from "./desk.ts";
import { type FollowUpDesk, followUpDeskReads, parseFollowUpDesk } from "./desk-follow-ups.ts";
import {
  EMPTY_REVIEW,
  isChecking,
  isLiveCheck,
  parseReview,
  type ReviewView,
  reviewReads,
  withCheckRun,
  withReceipt,
} from "./review.ts";
import { LIVE_TURN_STATUSES, parseDoc, parseDocs } from "./rows.ts";
import { clean, sameJson } from "./support.ts";
import {
  type AggregateKind,
  type AggregateMap,
  appendItemText,
  putAggregate,
  putItem,
  Tx,
} from "./tx.ts";

export interface ThreadView {
  thread: Thread;
  project: Project;
  checkout: Checkout | null;
  /** The thread's non-terminal turn (I-T1: at most one). */
  activeTurn: Turn | null;
  /** Requests in state open or claimed. */
  requests: Request[];
  /** Queue entries pending, held or dispatching, by position. */
  queue: QueueEntry[];
  /** The most recent turn by seq, terminal or not. */
  latestTurn: { id: TurnId; status: TurnStatus; seq: number } | null;
  /** The latest Receipt and the check runs (absent: none, as for a thread made in this step). */
  review?: ReviewView;
  /** Held wakes and waiting follow-ups the thread owns, for its Desk entries. */
  followUps?: FollowUpDesk;
  /** What ended unseen, and what the user has seen of the thread's Desk entries (absent: nothing). */
  attention?: Attention;
}

/**
 * Where the thread's provider runs: its checkout (a chat's is its private folder), or the project
 * folder while a new worktree has no path yet.
 */
export function workDir(v: ThreadView): string {
  const c = v.checkout;
  return c && c.path !== "" ? c.path : v.project.path;
}

export interface LoadedView {
  view: ThreadView;
  maxItemSeq: number;
  maxTurnSeq: number;
}

export async function loadView(store: Store, threadId: string): Promise<LoadedView | null> {
  const t = [threadId];
  const { results } = await store.read([
    { sql: "SELECT doc FROM threads WHERE id = ?", params: t },
    {
      sql: "SELECT doc FROM projects WHERE id = (SELECT project_id FROM threads WHERE id = ?)",
      params: t,
    },
    {
      sql: "SELECT doc FROM checkouts WHERE id = (SELECT checkout_id FROM threads WHERE id = ?)",
      params: t,
    },
    {
      sql: `SELECT doc FROM turns WHERE thread_id = ? AND status IN ${LIVE_TURN_STATUSES}`,
      params: t,
    },
    {
      sql: `SELECT doc FROM requests WHERE thread_id = ? AND state IN ('open', 'claimed')
            ORDER BY created_at, id`,
      params: t,
    },
    {
      sql: `SELECT doc FROM queue_entries WHERE thread_id = ?
              AND state IN ('pending', 'held', 'dispatching') ORDER BY position, created_at`,
      params: t,
    },
    {
      sql: "SELECT id, status, seq FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT 1",
      params: t,
    },
    { sql: "SELECT coalesce(max(seq), 0) AS n FROM items WHERE thread_id = ?", params: t },
    ...reviewReads(threadId),
    attentionRead(threadId),
    ...followUpDeskReads(threadId),
  ]);
  const [th, pr, co, turns, reqs, queue, latest, items, receipts, runs, seen, ...owned] = results;
  const thread = parseDoc<Thread>(th?.[0]);
  const project = parseDoc<Project>(pr?.[0]);
  if (!thread || !project) return null;
  const last = latest?.[0];
  return {
    view: {
      thread,
      project,
      checkout: parseDoc<Checkout>(co?.[0]),
      activeTurn: parseDocs<Turn>(turns ?? [])[0] ?? null,
      requests: parseDocs<Request>(reqs ?? []),
      queue: parseDocs<QueueEntry>(queue ?? []),
      latestTurn: last
        ? {
            id: String(last.id) as TurnId,
            status: String(last.status) as TurnStatus,
            seq: Number(last.seq),
          }
        : null,
      review: parseReview(threadId, receipts ?? [], runs ?? []),
      followUps: parseFollowUpDesk(threadId, owned),
      attention: parseAttention(threadId, seen ?? []),
    },
    maxItemSeq: Number(items?.[0]?.n ?? 0),
    maxTurnSeq: Number(last?.seq ?? 0),
  };
}

export interface StepEnv {
  hostId: HostId;
  next<K extends IdKind>(kind: K): IdOf<K>;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type NewItem = DistributiveOmit<Item, "id" | "threadId" | "seq" | "at">;

export class ThreadStep {
  readonly tx = new Tx();
  readonly at: string;
  readonly view: ThreadView;
  readonly env: StepEnv;
  /** Items this step knows in full: seeded with the live stream's items, plus every write here. */
  readonly known = new Map<string, Item>();
  /** Check runs that ended in this step: one may have been the last thing going on. */
  readonly endedChecks: CheckRun[] = [];
  readonly #before: ThreadView;
  /** Items written here, to index for search once the thread itself is written. */
  readonly #written = new Map<string, Item>();
  readonly #prevRevs = new Map<string, number | null>();
  readonly #dirty = new Map<string, { kind: AggregateKind; entity: AggregateMap[AggregateKind] }>();
  #itemSeq: number;
  #turnSeq: number;

  readonly #fresh: boolean;
  /** The step says something about the process, not the conversation: `updatedAt` stays. */
  #quiet = false;
  /** What the Desk delta is taken from, when not the loaded view (`deskSince`). */
  #deskBase: ThreadView | null = null;

  /** `fresh`: the thread (and its view) is new in this step and is inserted, not updated. */
  constructor(loaded: LoadedView, env: StepEnv, at: string, fresh = false) {
    this.#fresh = fresh;
    this.view = structuredClone(loaded.view);
    this.#before = loaded.view;
    this.env = env;
    this.at = at;
    this.#itemSeq = loaded.maxItemSeq;
    this.#turnSeq = loaded.maxTurnSeq;
    const v = loaded.view;
    this.#remember("thread", v.thread);
    if (v.checkout) this.#remember("checkout", v.checkout);
    if (v.activeTurn) this.#remember("turn", v.activeTurn);
    for (const r of v.requests) this.#remember("request", r);
    for (const q of v.queue) this.#remember("queueEntry", q);
  }

  get thread(): Thread {
    return this.view.thread;
  }

  #remember(kind: AggregateKind, e: { id: string; rev: number }): void {
    const key = `${kind}:${e.id}`;
    if (!this.#prevRevs.has(key)) this.#prevRevs.set(key, e.rev);
  }

  /** An aggregate read during the step (not part of the loaded view): remember its revision. */
  track<K extends AggregateKind>(kind: K, e: AggregateMap[K]): AggregateMap[K] {
    this.#remember(kind, e);
    return e;
  }

  /** Marks an aggregate changed; it's written once, at its latest state, when the step finishes. */
  put<K extends AggregateKind>(kind: K, e: AggregateMap[K]): AggregateMap[K] {
    const key = `${kind}:${e.id}`;
    if (!this.#prevRevs.has(key)) this.#prevRevs.set(key, e.rev);
    this.#dirty.set(key, { kind, entity: e });
    return e;
  }

  create<K extends AggregateKind>(kind: K, e: AggregateMap[K]): AggregateMap[K] {
    this.#prevRevs.set(`${kind}:${e.id}`, null);
    this.#dirty.set(`${kind}:${e.id}`, { kind, entity: e });
    return e;
  }

  nextTurnSeq(): number {
    this.#turnSeq += 1;
    return this.#turnSeq;
  }

  /** Appends a timeline item now (items are ordered by seq, assigned here). */
  addItem(item: NewItem, id?: ItemId): Item {
    this.#itemSeq += 1;
    const full = {
      ...item,
      id: id ?? this.env.next("ItemId"),
      threadId: this.thread.id,
      seq: this.#itemSeq,
      at: this.at,
    } as Item;
    putItem(this.tx, full, true);
    this.known.set(full.id, full);
    this.#written.set(full.id, full);
    return full;
  }

  updateItem(item: Item): void {
    putItem(this.tx, item, false);
    this.known.set(item.id, item);
    this.#written.set(item.id, item);
  }

  /** Appends streamed text to an assistant or reasoning item already written. */
  appendText(itemId: ItemId, text: string): void {
    appendItemText(this.tx, this.thread.id, itemId, text);
    const item = this.known.get(itemId);
    if (item && (item.type === "assistant" || item.type === "reasoning")) {
      this.known.set(itemId, { ...item, text: item.text + text });
    }
  }

  setTurn(turn: Turn): void {
    this.put("turn", turn);
    const live = ["queued", "starting", "running", "stopping", "unresolved"].includes(turn.status);
    if (live) {
      this.view.activeTurn = turn;
      this.view.attention = workBegan(this.view.attention ?? NO_ATTENTION);
    } else if (this.view.activeTurn?.id === turn.id) this.view.activeTurn = null;
    if (!this.view.latestTurn || this.view.latestTurn.seq <= turn.seq) {
      this.view.latestTurn = { id: turn.id, status: turn.status, seq: turn.seq };
    }
  }

  setRequest(r: Request): void {
    this.put("request", r);
    this.view.requests = this.view.requests.filter((x) => x.id !== r.id);
    if (r.state === "open" || r.state === "claimed") this.view.requests.push(r);
  }

  setQueueEntry(q: QueueEntry): void {
    this.put("queueEntry", q);
    const rest = this.view.queue.filter((x) => x.id !== q.id);
    if (q.state === "pending" || q.state === "held" || q.state === "dispatching") rest.push(q);
    this.view.queue = rest.sort((a, b) => a.position - b.position);
  }

  setCheckout(c: Checkout): void {
    this.put("checkout", c);
    this.view.checkout = c;
  }

  /** A Receipt (and the check runs it queued) was written in this step: it's the latest, unreviewed. */
  receiptAdded(r: Receipt, runs: readonly CheckRun[]): void {
    this.view.thread = { ...this.view.thread, latestReceiptId: r.id, review: "unreviewed" };
    this.view.review = withReceipt(r, runs, this.view.review ?? EMPTY_REVIEW);
  }

  /** An undo or a redo went back to another Receipt of the thread: it's the latest now. */
  receiptIs(r: Receipt, review: Thread["review"], view: ReviewView): void {
    this.tx.change({ op: "upsert", ref: { type: "receipt", id: r.id }, value: r }, [
      `thread:${r.threadId}`,
      `task:${r.taskId}`,
    ]);
    this.view.thread = { ...this.view.thread, latestReceiptId: r.id, review };
    this.view.review = view;
  }

  /** The thread's work ended, and that's news: it waits on the Desk until the user has seen it. */
  finished(work: FinishedWork): void {
    this.view.attention = workEnded(this.view.attention ?? NO_ATTENTION, work);
  }

  /** The user has the thread in front of them. */
  seen(): void {
    const entries = deskEntriesFor(this.view, this.env.hostId);
    this.view.attention = threadSeen(this.view.attention ?? NO_ATTENTION, entries);
  }

  /** A generated title replaces the first-message one (M3.22); the caller checked it may. */
  setGeneratedTitle(title: string): void {
    this.view.thread = { ...this.view.thread, title, titleSource: "generated" };
  }

  /** The engine ended the session's idle process. No news: the thread keeps its place in lists. */
  idleClosed(session: NonNullable<Thread["providerSession"]>): void {
    this.view.thread = {
      ...this.view.thread,
      providerSession: { ...session, idleClosedAt: this.at },
    };
    this.#quiet = true;
  }

  /** One of this thread's check runs was written in this step. */
  checkRunChanged(run: CheckRun): void {
    this.view.review = withCheckRun(run, this.view.review ?? EMPTY_REVIEW);
    if (!isLiveCheck(run.status)) this.endedChecks.push(run);
  }

  /**
   * A lane transaction changed the thread's follow-ups or held wakes outside any step: take this
   * step's Desk delta from `followUps` as they were before it, so the change is published.
   */
  deskSince(followUps: FollowUpDesk): void {
    this.#deskBase = { ...this.#before, followUps };
  }

  /** Builds the transaction: derived activity, changed aggregates, the thread, the Desk delta. */
  finish(): Tx {
    const v = this.view;
    const activity = deriveActivity({
      activeTurn: v.activeTurn?.status ?? null,
      // A sub-agent's request waits on its parent agent, not on the user (decisions/0006).
      openRequest: v.requests.some((r) => r.state === "open" && !r.routedTo),
      childAwaitingLaunchApproval: false,
      threadHold: v.thread.hold !== null,
      headQueueEntryHeld: v.queue[0]?.state === "held",
      liveCheckRun: isChecking(v.review),
      activeChildren: (v.followUps?.agentsSince ?? null) !== null,
    });
    v.thread = clean({ ...v.thread, activity, activeTurnId: v.activeTurn?.id ?? null });
    for (const [key, { kind, entity }] of this.#dirty) {
      putAggregate(this.tx, kind, clean(entity), this.#prevRevs.get(key) ?? null);
    }
    if (this.#fresh) {
      putAggregate(this.tx, "thread", v.thread, null);
    } else if (!sameJson(v.thread, this.#before.thread)) {
      const thread = this.#quiet ? v.thread : { ...v.thread, updatedAt: this.at };
      putAggregate(this.tx, "thread", thread, this.#before.thread.rev);
    }
    for (const item of this.#written.values()) {
      const words = indexText(item);
      if (words) this.tx.write(words);
    }
    // Putting a thread away, or settling its review, says the user is done with what it finished.
    const { state, review } = v.thread;
    const settled = review !== "unreviewed" && review !== this.#before.thread.review;
    if (state !== "open" || settled) v.attention = workBegan(v.attention ?? NO_ATTENTION);
    const attention = v.attention ?? NO_ATTENTION;
    if (!sameJson(this.#before.attention ?? NO_ATTENTION, attention)) {
      this.tx.write(attentionWrite(v.thread.id, attention));
    }
    this.#deskDelta();
    return this.tx;
  }

  #deskDelta(): void {
    const was = this.#fresh ? [] : deskEntriesFor(this.#deskBase ?? this.#before, this.env.hostId);
    const before = new Map(was.map((e) => [e.id, e]));
    const after = deskEntriesFor(this.view, this.env.hostId);
    for (const e of after) {
      if (!sameJson(before.get(e.id), e)) {
        this.tx.change({ op: "upsert", ref: { type: "deskEntry", id: e.id }, value: e }, ["desk"]);
      }
      before.delete(e.id);
    }
    for (const id of before.keys()) {
      this.tx.change({ op: "remove", ref: { type: "deskEntry", id } }, ["desk"]);
    }
  }
}
