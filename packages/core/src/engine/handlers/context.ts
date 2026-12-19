// What a command handler gets, and the two places it can run: a thread's actor (one step, so the
// command's receipt commits with the thread's change), or the global lane for everything else.
import type { CommandName, ThreadId } from "@mythra/protocol";
import type { TransactionResult } from "../../store/store.ts";
import type { CommandMeta, ThreadActor } from "../actor.ts";
import type { EngineCore } from "../core.ts";
import { notFound } from "../errors.ts";
import { threadOf } from "../rows.ts";
import { iso } from "../support.ts";
import { Tx } from "../tx.ts";
import type { ThreadStep } from "../view.ts";

export interface HandlerCtx {
  core: EngineCore;
  cmd: CommandMeta;
  expectRev: number | undefined;
}

export interface Handled {
  tx: Tx;
  commit: TransactionResult;
}

// biome-ignore lint/suspicious/noExplicitAny: each handler parses its own args shape
export type Handler = (ctx: HandlerCtx, args: any) => Promise<Handled>;
export type HandlerTable = Partial<Record<CommandName, Handler>>;

/** Runs the command as one step of the thread's actor. */
export async function onThread(
  ctx: HandlerCtx,
  threadId: string,
  fn: (s: ThreadStep, actor: ThreadActor) => unknown,
): Promise<Handled> {
  const actor = ctx.core.actor(threadId as ThreadId);
  const r = await actor.step((s) => fn(s, actor), ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}

/** Routes by an entity that belongs to a thread (a turn, request or queue entry). */
export async function onOwner(
  ctx: HandlerCtx,
  table: "turns" | "requests" | "queue_entries",
  id: string,
  what: string,
  fn: (s: ThreadStep, actor: ThreadActor) => unknown,
): Promise<Handled> {
  const threadId = await threadOf(ctx.core.store, table, id);
  if (!threadId) throw notFound(what, id);
  return onThread(ctx, threadId, fn);
}

/** Runs the command on the global lane, in its own transaction. */
export function onGlobal(ctx: HandlerCtx, fn: (tx: Tx, at: string) => unknown): Promise<Handled> {
  return ctx.core.global.run(async () => {
    const tx = new Tx();
    await fn(tx, iso(ctx.core.ports.clock.now()));
    const commit = await ctx.core.commit(tx, ctx.cmd);
    return { tx, commit };
  });
}
