// The checkout lease of a turn group (lifecycle.md §6, PLAN M3.31). A parent and its `shared`
// sub-agents write one checkout as one writer group, so the lease stays held until the group's last
// turn ends, whichever thread it belongs to. Guards the bug M3.28 found: once the parent's own turn
// ended, the lease read free while a sub-agent still wrote there, so Keep, a check run, Undo or
// another thread's turn could start under it. The members are stored with the lease (schema v8),
// so a restart reads them, and recovery frees the lease of the turns the crash ended.
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckRun, UndoPreview } from "@mythra/protocol";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { BINDING, call, LOCAL, McpFixture, until } from "./testing.ts";

/** Each side waits for a steer, so the test decides when each turn ends. */
const waits: FakeScript = {
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};
/** Once steered, the sub-agent's provider process dies mid-turn. */
const crashes: FakeScript = {
  turns: [{ steps: [{ op: "waitSteer" }, { op: "exit", code: 1 }] }],
};
const LIVE_CHECK: readonly CheckRun["status"][] = ["queued", "preparing", "running", "verifying"];

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

/** The project folder's lease as stored: its state, the group's thread, and the member turns. */
async function stored(fx: McpFixture) {
  const row = await fx.engine.store.get<{
    state: string;
    writer_ref: string | null;
    member_ids: string;
  }>("SELECT state, writer_ref, member_ids FROM checkout_leases");
  return {
    state: row?.state,
    writer: row?.writer_ref ?? null,
    members: JSON.parse(row?.member_ids ?? "[]") as string[],
  };
}

/** A host command at the thread's current revision: "ok", or the error code. */
async function attempt(fx: McpFixture, method: string, args: Record<string, unknown>) {
  const rev = (await fx.thread(args.threadId as string)).thread.rev;
  const cmd = { id: randomUUID(), expectRev: rev };
  const r = await fx.engine.dispatch(LOCAL, { method, params: { cmd, args } });
  return r.ok ? "ok" : (r.error.data as { code: string }).code;
}

async function preview(fx: McpFixture, threadId: string, turnId: string): Promise<UndoPreview> {
  const r = await fx.engine.dispatch(LOCAL, {
    method: "undo.preview",
    params: { threadId, turnId },
  });
  if (!r.ok) throw new Error(`undo.preview: ${r.error.message}`);
  return r.result as UndoPreview;
}

const running = (fx: McpFixture, threadId: string) =>
  until(async () => (await fx.thread(threadId)).turns.find((t) => t.status === "running"));

/** The parent starts a `shared` sub-agent (the default isolation), which keeps working. */
async function delegate(fx: McpFixture, parent: Awaited<ReturnType<McpFixture["parentRunning"]>>) {
  const agent = await fx.client(parent.server);
  const d = await call<{ childThreadId: string }>(agent, "mythra_delegate", {
    task: "Draft the notes",
    target: { providerId: "claude" },
  });
  expect(d.isError).toBe(false);
  const turn = await running(fx, d.body.childThreadId);
  return { threadId: d.body.childThreadId, turnId: turn.id };
}

/** Steers the turn to its end and waits until it ended. */
async function endTurn(fx: McpFixture, threadId: string, turnId: string): Promise<void> {
  await fx.ok("turn.steer", { threadId, turnId, input: { text: "wrap up" } });
  await until(async () =>
    (await fx.thread(threadId)).turns.find((t) => t.id === turnId && t.endedAt),
  );
}

/** The Receipt the turn's end built; post-run checks are queued in the same step. */
const receiptOf = (fx: McpFixture, turnId: string) =>
  until(() =>
    fx.engine.store.get<{ id: string }>("SELECT id FROM receipts WHERE turn_id = ?", [turnId]),
  );

describe("the checkout lease of a turn group", () => {
  it("stays held while a sub-agent works after the parent's turn ended: Keep, checks and Undo wait", async () => {
    f = await McpFixture.start({ parent: waits, child: waits, git: true, checks: true });
    const fx = f;
    const parent = await fx.parentRunning();
    await fx.ok("checks.save", {
      projectId: fx.projectId,
      draft: { name: "node", command: "node --version", kind: "candidate" },
    });
    writeFileSync(join(fx.projectDir, "plan.md"), "the parent's plan\n");
    const child = await delegate(fx, parent);
    await endTurn(fx, parent.threadId, parent.turnId);
    const first = await receiptOf(fx, parent.turnId);

    // The parent's own turn is over; the sub-agent's turn still holds the checkout for the group.
    expect(await stored(fx)).toEqual({
      state: "held",
      writer: parent.threadId,
      members: [child.turnId],
    });
    const keep = { threadId: parent.threadId, receiptId: first.id, message: "Keep the plan" };
    expect(await attempt(fx, "attempt.keep", keep)).toBe("THREAD_BUSY");
    expect(await attempt(fx, "checks.run", { threadId: parent.threadId })).toBe("THREAD_BUSY");
    const blocked = await preview(fx, parent.threadId, parent.turnId);
    expect(blocked).toMatchObject({ blocked: "subagent", files: [{ path: "plan.md" }] });
    const undo = { threadId: parent.threadId, turnId: parent.turnId, previewId: blocked.previewId };
    expect(await attempt(fx, "turn.undo", undo)).toBe("THREAD_BUSY");
    expect(existsSync(join(fx.projectDir, "plan.md"))).toBe(true);

    // The sub-agent ends; its result wakes the parent, whose run ends too. Then nothing holds it.
    await endTurn(fx, child.threadId, child.turnId);
    const wake = await until(async () =>
      (await fx.thread(parent.threadId)).turns.find(
        (t) => t.origin === "childWake" && t.status === "completed",
      ),
    );
    await receiptOf(fx, child.turnId);
    const last = await receiptOf(fx, wake.id);
    await until(async () => {
      const [p, c] = await Promise.all([fx.thread(parent.threadId), fx.thread(child.threadId)]);
      const runs = [...p.checkRuns, ...c.checkRuns];
      return !p.thread.activeTurnId && runs.every((r) => !LIVE_CHECK.includes(r.status));
    });
    expect(await stored(fx)).toEqual({ state: "free", writer: null, members: [] });
    // I-K3: the parent's first post-run checks never started under the sub-agent.
    const runs = (await fx.thread(parent.threadId)).checkRuns;
    expect(runs.filter((r) => r.turnId === parent.turnId)).toEqual([]);

    expect(await attempt(fx, "checks.run", { threadId: parent.threadId })).toBe("ok");
    await until(async () =>
      (await fx.thread(parent.threadId)).checkRuns.every((r) => !LIVE_CHECK.includes(r.status)),
    );
    expect(await attempt(fx, "attempt.keep", { ...keep, receiptId: last.id })).toBe("ok");
    const free = await preview(fx, parent.threadId, parent.turnId);
    expect(free.blocked).toBeNull();
    const again = { ...undo, previewId: free.previewId };
    expect(await attempt(fx, "turn.undo", again)).toBe("ok");
    expect(existsSync(join(fx.projectDir, "plan.md"))).toBe(false);
  });

  it("keeps another thread's turn waiting for the sub-agent, and frees the checkout when it crashes", async () => {
    f = await McpFixture.start({ parent: waits, child: crashes, git: true });
    const fx = f;
    const parent = await fx.parentRunning();
    const child = await delegate(fx, parent);
    await endTurn(fx, parent.threadId, parent.turnId);

    // Another thread in the same folder: its turn waits for the lease (I-L1), on no timer.
    const other = await fx.ok<{ threadId: string }>("thread.create", {
      projectId: fx.projectId,
      binding: BINDING,
      checkout: { kind: "projectFolder" },
      message: { text: "Tidy the notes" },
    });
    const waiting = await until(async () =>
      (await fx.thread(other.threadId)).turns.find(
        (t) => t.status === "running" || t.waitingFor === "lease",
      ),
    );
    expect(waiting).toMatchObject({ status: "queued", waitingFor: "lease" });
    expect(await stored(fx)).toMatchObject({ state: "held", members: [child.turnId] });

    // The sub-agent's provider dies: its turn fails, leaves the group, and the lease frees.
    await fx.ok("turn.steer", { ...child, input: { text: "go on" } });
    const failed = await until(async () =>
      (await fx.thread(child.threadId)).turns.find(
        (t) => t.id === child.turnId && t.status === "failed",
      ),
    );
    expect(failed.error?.kind).toBe("crash");
    // The waiting thread gets the checkout (after the parent's wake run, if that came first).
    const turn = await running(fx, other.threadId);
    await endTurn(fx, other.threadId, turn.id);
    await until(async () =>
      (await fx.thread(parent.threadId)).turns.find(
        (t) => t.origin === "childWake" && t.status === "completed",
      ),
    );
    expect(await stored(fx)).toEqual({ state: "free", writer: null, members: [] });
  });

  it("is stored, so a restart reads it, and recovery frees what the crash ended", async () => {
    f = await McpFixture.start({ parent: waits, child: waits, git: true, checks: true });
    const fx = f;
    const parent = await fx.parentRunning();
    writeFileSync(join(fx.projectDir, "plan.md"), "the parent's plan\n");
    const child = await delegate(fx, parent);
    await endTurn(fx, parent.threadId, parent.turnId);
    const receipt = await receiptOf(fx, parent.turnId);
    const keep = { threadId: parent.threadId, receiptId: receipt.id, message: "Keep the plan" };
    expect(await stored(fx)).toEqual({
      state: "held",
      writer: parent.threadId,
      members: [child.turnId],
    });
    expect(await attempt(fx, "attempt.keep", keep)).toBe("THREAD_BUSY");

    // A crash: the sub-agent's provider died with the engine, so recovery ends its turn and the
    // lease frees with its members. No wake starts on its own after a restart (I-C5).
    await fx.crashAndRestart();
    const turn = (await fx.thread(child.threadId)).turns.find((t) => t.id === child.turnId);
    expect(turn?.status).toBe("interrupted");
    expect(await stored(fx)).toEqual({ state: "free", writer: null, members: [] });
    expect(await attempt(fx, "attempt.keep", keep)).toBe("ok");
  });
});
