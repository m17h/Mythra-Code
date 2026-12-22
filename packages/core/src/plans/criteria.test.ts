// The default criteria seeder (M5.2). Its one way to go wrong is silently: the task's revision moves
// while its worktree is set up, so a pin that loses that race must be tried again, as a new command
// for the new revision, and in order.
import type { Principal } from "@mythra/protocol";
import { expect, it } from "vitest";
import type { DispatchReply, Envelope } from "../engine/bus.ts";
import type { Store } from "../store/store.ts";
import { pinCriteria } from "./criteria.ts";

const principal: Principal = { id: "local:test", kind: "local", scopes: ["host"] };

it("pins every statement in order, again with a new command when the task changed meanwhile", async () => {
  let rev = 1;
  const task = () => ({ id: "tsk_1", rev, request: { itemId: "itm_1", text: "Do it" } });
  const store = {
    get: async (sql: string) =>
      sql.includes("tasks") ? { doc: JSON.stringify(task()) } : { n: 1 },
  } as unknown as Store;
  const pinned: string[] = [];
  const ids = new Set<string>();
  const log: unknown[] = [];
  let answer: "CAPABILITY_UNSUPPORTED" | null = null;
  const dispatch = async (_: Principal, e: Envelope) => {
    const { cmd, args } = e.params as {
      cmd: { id: string; expectRev: number };
      args: { text: string; kind: string; sourceItemId?: string };
    };
    ids.add(cmd.id);
    // The worktree's setup writes the task right before the first pin arrives.
    if (ids.size === 1) rev++;
    const code = answer ?? (cmd.expectRev === rev ? null : "REVISION_CONFLICT");
    if (code) return { ok: false, error: { code: 0, message: code, data: { code } } };
    expect(args).toMatchObject({ kind: "statement", sourceItemId: "itm_1" });
    pinned.push(args.text);
    rev++;
    return { ok: true, result: {} };
  };
  const seeder = pinCriteria(store, dispatch as unknown as () => Promise<DispatchReply>, (m) =>
    log.push(m),
  );
  const statements = ["It parses", "It ticks"];
  await seeder.seed({ principal, taskId: "tsk_1" as never, statements });
  expect(pinned).toEqual(statements);
  expect(ids.size).toBe(3);

  // An engine without done criteria: one question, no noise.
  answer = "CAPABILITY_UNSUPPORTED";
  await seeder.seed({ principal, taskId: "tsk_1" as never, statements });
  expect(ids.size).toBe(4);
  expect(log).toEqual([]);
});
