// mythra_thread_read (subagents.md §2.3), from Mythra's own records: any thread for a top-level agent
// (PLAN I3), an archived one too; a sub-agent reads its own delegation tree. Paged by position (the
// item's seq), each item capped, each response at most 30 KB.
import { Buffer } from "node:buffer";
import type { Item, Thread } from "@mythra/protocol";
import type { ThreadReadArgs, ThreadReadOutcome } from "@mythra/protocol/mcp";
import { loadThread, parseDocs } from "../engine/rows.ts";
import { type AgentCaller, type DelegationCtx, ToolError } from "./context.ts";
import { renderReport } from "./results.ts";

const RESPONSE_MAX = 30 * 1024;
const LINK = /^mythra:\/\/thread\//;
const MESSAGE_TYPES = "('user', 'assistant', 'report')";

function textOf(i: Item): string {
  switch (i.type) {
    case "user":
    case "assistant":
    case "reasoning":
      return i.text;
    case "report":
      return renderReport(i.report);
    case "tool":
      return [i.title, i.command?.cmd, i.summary].filter(Boolean).join("\n");
    case "notice":
      return i.text;
    case "request":
      return `(request ${i.requestId})`;
    case "visual":
      return `(${i.kind} visual: ${i.title})`;
    case "image":
      return `(image: ${i.title ?? i.alt ?? i.source})`;
  }
}

const roleOf = (i: Item) =>
  i.type === "user"
    ? i.origin === "childWake"
      ? "engine"
      : "user"
    : i.type === "assistant" || i.type === "reasoning" || i.type === "report"
      ? "agent"
      : "system";

/** The thread named by its ID or its link. */
export const threadIdIn = (a: ThreadReadArgs) => a.threadId.trim().replace(LINK, "");

/** Whether what was read has the last thing the thread's agent said. */
export async function showsFinalMessage(
  ctx: DelegationCtx,
  read: ThreadReadOutcome,
): Promise<boolean> {
  const last = await ctx.core.store.get<{ id: string }>(
    `SELECT id FROM items WHERE thread_id = ? AND type IN ('assistant', 'report')
       ORDER BY seq DESC LIMIT 1`,
    [read.thread.id],
  );
  return last !== undefined && read.items.some((i) => i.itemId === last.id);
}

async function rootOf(ctx: DelegationCtx, threadId: string): Promise<string | null> {
  const r = await ctx.core.store.get<{ root_thread_id: string }>(
    "SELECT root_thread_id FROM threads WHERE id = ?",
    [threadId],
  );
  return r?.root_thread_id ?? null;
}

export async function readThread(
  ctx: DelegationCtx,
  c: AgentCaller,
  a: ThreadReadArgs,
): Promise<{ out: ThreadReadOutcome; thread: Thread; lastItemSeq: number | null }> {
  const { store } = ctx.core;
  const id = threadIdIn(a);
  const [mine, theirs] = await Promise.all([rootOf(ctx, c.threadId), rootOf(ctx, id)]);
  if (c.depth > 0 && (mine === null || mine !== theirs)) {
    throw new ToolError(
      "outside_subtree",
      "A sub-agent can read only the threads of the agents it works with.",
    );
  }
  const thread = theirs ? await loadThread(store, id) : null;
  if (!thread || thread.removedAt) {
    throw new ToolError("not_found", `No thread ${id}.`, "Look for it with mythra_thread_find.");
  }
  const lineage = await store.get<{ parent_thread_id: string | null; depth: number }>(
    "SELECT parent_thread_id, depth FROM threads WHERE id = ?",
    [thread.id],
  );
  const types = a.view === "messages" ? `AND type IN ${MESSAGE_TYPES}` : "";
  let rows: Item[];
  if (a.itemId) {
    rows = parseDocs<Item>(
      await store.all("SELECT doc FROM items WHERE thread_id = ? AND id = ?", [
        thread.id,
        a.itemId,
      ]),
    );
  } else if (a.after !== undefined) {
    rows = parseDocs<Item>(
      await store.all(
        `SELECT doc FROM items WHERE thread_id = ? AND seq > ? ${types} ORDER BY seq LIMIT ?`,
        [thread.id, a.after, a.limit + 1],
      ),
    );
  } else {
    const before = a.before ?? Number.MAX_SAFE_INTEGER;
    rows = parseDocs<Item>(
      await store.all(
        `SELECT doc FROM items WHERE thread_id = ? AND seq < ? ${types} ORDER BY seq DESC LIMIT ?`,
        [thread.id, before, a.limit + 1],
      ),
    ).reverse();
  }
  const more = rows.length > a.limit;
  if (more) rows = a.after !== undefined ? rows.slice(0, a.limit) : rows.slice(1);
  const items: ThreadReadOutcome["items"] = [];
  let used = 0;
  let cut = false;
  for (const i of rows) {
    const full = textOf(i);
    const from = a.itemId ? (a.textOffset ?? 0) : 0;
    const text = full.slice(from, from + a.maxCharsPerItem);
    const truncated = from + text.length < full.length;
    const size = Buffer.byteLength(text, "utf8") + 200;
    if (used + size > RESPONSE_MAX && items.length > 0) {
      cut = true;
      break;
    }
    used += size;
    items.push({
      position: i.seq,
      itemId: i.id,
      role: roleOf(i),
      type: i.type,
      text,
      truncated,
      ...(truncated ? { nextTextOffset: from + text.length } : {}),
    });
  }
  const last = items.at(-1)?.position ?? null;
  const first = items[0]?.position ?? null;
  return {
    thread,
    lastItemSeq: last,
    out: {
      thread: {
        id: thread.id,
        title: thread.title,
        status: thread.activity,
        providerId: thread.binding.provider,
        model: thread.binding.model,
        parentThreadId: lineage?.parent_thread_id ?? null,
        depth: Number(lineage?.depth ?? 0),
        ...(thread.state === "archived" ? { archived: true } : {}),
      },
      items,
      nextPosition: last,
      earlierPosition: first !== null && (a.after === undefined ? more : true) ? first : null,
      hasMore: more || cut,
    },
  };
}

/** Whether `threadId` is a descendant of `ancestorId` (sends and cancels stay in the subtree, F20). */
export async function inSubtree(
  ctx: DelegationCtx,
  ancestorId: string,
  threadId: string,
): Promise<boolean> {
  let cur: string | null = threadId;
  for (let n = 0; cur && n < 16; n++) {
    const row: { parent_thread_id: string | null } | undefined = await ctx.core.store.get(
      "SELECT parent_thread_id FROM threads WHERE id = ?",
      [cur],
    );
    cur = row?.parent_thread_id ?? null;
    if (cur === ancestorId) return true;
  }
  return false;
}
