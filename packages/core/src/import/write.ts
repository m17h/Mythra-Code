// One imported 1.x thread, written in a transaction: its task, thread, checkout when new, and its
// history as completed turns and items (PLAN M7.1). History is display-only: the turns never ran in
// this engine, and a provider session is kept only where Claude can resume it. The turns and items
// are written without change records: nobody is subscribed to a thread that doesn't exist yet.
import type { V1Entry, V1Thread, V1Transcript } from "@mythra/import-v1";
import type {
  Binding,
  Checkout,
  Item,
  ItemId,
  Project,
  Task,
  Thread,
  ThreadId,
  ThreadTitleSource,
  Turn,
  TurnId,
} from "@mythra/protocol";
import type { IdPort } from "../engine/ports.ts";
import { AGGREGATES, putAggregate, type Tx } from "../engine/tx.ts";
import { insertRow } from "../store/sql.ts";

/** Why an imported thread has no history, or how its history can be used. */
export type HistoryNote = "resumable" | "readOnly" | "stayedBehind" | "unreadable";

export interface ImportedThread {
  v1: V1Thread;
  /** Chosen first: a chat's folder is named after it. */
  threadId: ThreadId;
  project: Project;
  checkout: Checkout;
  /** The checkout is new in this transaction (a chat's own; a project's first). */
  checkoutIsNew: boolean;
  binding: Binding;
  transcript: V1Transcript | null;
  history: HistoryNote;
  /** When the import runs; an imported thread's time is 1.x's, where it kept one. */
  at: string;
}

const NOTES: Record<HistoryNote, string> = {
  resumable:
    "Brought over from Mythra Code 1.x. Claude Code picks this conversation up where it left off.",
  readOnly:
    "Brought over from Mythra Code 1.x. The agent starts fresh from your next message; the history above it is for reading.",
  stayedBehind:
    "Brought over from Mythra Code 1.x. Its messages stayed with the provider in 1.x, so only its title came over.",
  unreadable:
    "Brought over from Mythra Code 1.x. Its history couldn't be read, so only its title came over.",
};

const SUMMARY_MAX = 2_000;
const clip = (s: string) => (s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX)}…` : s);

function titleOf(t: ImportedThread): { title: string; titleSource: ThreadTitleSource } {
  if (t.v1.title) return { title: t.v1.title.slice(0, 200), titleSource: "user" };
  const first = t.transcript?.entries.find((e) => e.kind === "user");
  const line = (first?.kind === "user" ? first.text : t.v1.preview).split(/\r?\n/)[0]?.trim();
  return line
    ? { title: line.slice(0, 80), titleSource: "firstMessage" }
    : { title: "Imported thread", titleSource: "placeholder" };
}

/** Builds turns and items from 1.x's entries: a turn starts at each message the user sent. */
class History {
  readonly items: Item[] = [];
  readonly turns: Turn[] = [];
  #seq = 0;
  #turn: Turn | null = null;
  readonly #ids: IdPort;
  readonly #threadId: ThreadId;
  readonly #binding: Binding;
  readonly #at: string;

  constructor(ids: IdPort, threadId: ThreadId, binding: Binding, at: string) {
    this.#ids = ids;
    this.#threadId = threadId;
    this.#binding = binding;
    this.#at = at;
  }

  #base(turnId: TurnId | null) {
    this.#seq += 1;
    return {
      id: this.#ids.next("ItemId"),
      threadId: this.#threadId,
      turnId,
      seq: this.#seq,
      at: this.#at,
    };
  }

  notice(text: string) {
    this.items.push({ ...this.#base(null), type: "notice", notice: "info", text });
  }

  add(e: V1Entry): void {
    if (e.kind === "user") {
      const turn: Turn = {
        id: this.#ids.next("TurnId"),
        rev: 0,
        threadId: this.#threadId,
        seq: this.turns.length + 1,
        input: { text: e.text },
        binding: this.#binding,
        origin: "user",
        status: "completed",
        delivery: "accepted",
        stopRequested: false,
        runtime: { generation: 0 },
        createdAt: this.#at,
        startedAt: this.#at,
        endedAt: this.#at,
      };
      this.turns.push(turn);
      this.#turn = turn;
      const images = e.images
        ? `\n\n(${e.images} ${e.images === 1 ? "image" : "images"} not brought over)`
        : "";
      this.items.push({
        ...this.#base(turn.id),
        type: "user",
        text: e.text + images,
        attachments: [],
        origin: "user",
      });
    } else {
      const base = this.#base(this.#turn?.id ?? null);
      if (e.kind === "assistant")
        this.items.push({ ...base, type: "assistant", text: e.text, streaming: false });
      else if (e.kind === "reasoning")
        this.items.push({ ...base, type: "reasoning", text: e.text, streaming: false });
      else if (e.kind === "note")
        this.items.push({ ...base, type: "notice", notice: "info", text: e.text });
      else {
        this.items.push({
          ...base,
          type: "tool",
          tool: e.tool,
          status: e.status,
          title: e.title,
          ...(e.detail ? { summary: clip(e.detail) } : {}),
          ...(e.tool === "command" ? { command: { cmd: e.title } } : {}),
        });
      }
    }
    if (this.#turn && e.turnMs !== undefined) {
      this.#turn.endedAt = new Date(Date.parse(this.#at) + e.turnMs).toISOString();
    }
  }
}

/** Writes the thread in `tx`; returns its id and the first message's item, for the task. */
export function writeImportedThread(tx: Tx, ids: IdPort, t: ImportedThread) {
  const when = t.v1.updatedAt ?? t.at;
  const threadId = t.threadId;
  const taskId = ids.next("TaskId");
  const history = new History(ids, threadId, t.binding, when);
  history.notice(NOTES[t.history]);
  for (const e of t.transcript?.entries ?? []) history.add(e);
  const { title, titleSource } = titleOf(t);
  const first = history.items.find((i) => i.type === "user");
  const task: Task = {
    id: taskId,
    rev: 0,
    projectId: t.project.id,
    title,
    state: "open",
    baseSnapshotId: null,
    request: {
      itemId: (first?.id ?? ids.next("ItemId")) as ItemId,
      text: first?.type === "user" ? first.text : "",
    },
    createdAt: when,
  };
  const thread: Thread = {
    id: threadId,
    rev: 0,
    projectId: t.project.id,
    taskId,
    label: "A",
    title,
    titleSource,
    binding: t.binding,
    checkoutId: t.checkout.id,
    lineage: { kind: "root" },
    state: t.v1.archived ? "archived" : "open",
    importedFrom: `v1:${t.v1.key}`,
    review: "unreviewed",
    activity: "idle",
    hold: null,
    activeTurnId: null,
    latestReceiptId: null,
    ...(t.history === "resumable"
      ? { providerSession: { sessionId: t.v1.key, runtimeGeneration: 0 } }
      : {}),
    createdAt: when,
    updatedAt: when,
  };
  if (t.checkoutIsNew) putAggregate(tx, "checkout", t.checkout, null);
  putAggregate(tx, "task", task, null);
  putAggregate(tx, "thread", thread, null);
  for (const turn of history.turns) {
    tx.write(
      insertRow("turns", { id: turn.id, rev: 0, ...AGGREGATES.turn.insert(turn), doc: turn }),
    );
  }
  for (const item of history.items) {
    tx.write(
      insertRow("items", {
        id: item.id,
        thread_id: item.threadId,
        turn_id: item.turnId,
        seq: item.seq,
        type: item.type,
        at: item.at,
        doc: item,
      }),
    );
  }
  return { threadId, items: history.items.length };
}
