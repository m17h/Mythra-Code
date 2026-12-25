// Hand-off end to end through dispatch: the real engine and store, a temp Git repo, and the
// scripted fake provider registered as both Codex and Claude.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HandoffPreview, Item, Thread } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import type { DispatchReply } from "../engine/bus.ts";
import { Harness, principal, until } from "../engine/testing/harness.ts";

const CLAUDE = { provider: "claude", model: "fake-opus", permissionMode: "ask" } as const;
const TERMINAL = ["completed", "failed", "interrupted", "cancelled", "abandoned"];

let h: Harness | null = null;
afterEach(async () => {
  const errors = h?.errors ?? [];
  await h?.close();
  h = null;
  if (errors.length) console.log("ENGINE ERRORS", errors);
});

function engine(): Harness {
  if (!h) throw new Error("no engine");
  return h;
}

async function preview(sourceThreadId: string): Promise<HandoffPreview> {
  const params = { sourceThreadId, target: CLAUDE };
  const r = await engine().engine.dispatch(principal(), { method: "handoff.preview", params });
  if (!r.ok) throw new Error(`handoff.preview: ${r.error.message}`);
  return r.result as HandoffPreview;
}

async function start(
  p: HandoffPreview,
  o: { briefing?: string; checkout?: "same" | "newWorktree" } = {},
): Promise<DispatchReply> {
  const rev = (await engine().thread(p.sourceThreadId)).thread.rev;
  const args = {
    sourceThreadId: p.sourceThreadId,
    previewId: p.previewId,
    sourceTree: p.sourceTree,
    briefing: o.briefing ?? p.briefing,
    target: CLAUDE,
    checkout: o.checkout ?? "same",
  };
  return engine().dispatch("handoff.start", args, { expectRev: rev });
}

const code = (r: DispatchReply) => (r.ok ? "ok" : r.error.data.code);
const why = (r: DispatchReply) => (r.ok ? null : r.error.data.details);
const started = (r: DispatchReply) => {
  if (!r.ok) throw new Error(`handoff.start: ${r.error.message}`);
  return (r.result as { result: { threadId: string; turnId: string } }).result;
};

const ended = (threadId: string, turnId: string) =>
  until(async () => {
    const t = await engine().turn(threadId, turnId);
    return TERMINAL.includes(t.status) ? t : null;
  });

async function send(threadId: string, text: string): Promise<Record<string, string>> {
  const rev = (await engine().thread(threadId)).thread.rev;
  return engine().ok("turn.send", { threadId, input: { text } }, { expectRev: rev });
}

// Each test takes about 3 s alone; Git on a loaded Windows machine can triple that.
describe("hand-off", () => {
  it("builds the same briefing for the same source and refuses a stale one", async () => {
    h = await Harness.start(
      { turns: [turn().text("I moved the redirect into redirect.ts.").end()] },
      { git: true, claude: { turns: [] } },
    );
    const { threadId, turnId } = await h.newThread(await h.project(), "Fix the login redirect");
    await ended(threadId, turnId as string);
    writeFileSync(join(h.projectDir, "redirect.ts"), "export const to = '/home';\n");

    const first = await preview(threadId);
    const again = await preview(threadId);
    expect(again).toEqual(first);
    expect(first.briefingDigest).toBe(sha256(first.briefing));
    expect(first.briefing).toContain("## Goal\n\nFix the login redirect");
    expect(first.briefing).toContain("- added redirect.ts: +1 -0");
    expect(first.briefing).toContain("I moved the redirect into redirect.ts.");
    expect(first.briefing).toContain(`tree ${first.sourceTree}`);
    expect(first).toMatchObject({ sourceBusy: false, sameCheckoutAllowed: true });

    // The files changed after the briefing was made.
    writeFileSync(join(h.projectDir, "redirect.ts"), "export const to = '/login';\n");
    const changed = await start(first);
    expect([code(changed), why(changed)]).toEqual(["STALE_SOURCE", { reason: "files" }]);

    // The source ran again after the briefing was made.
    const next = await send(threadId, "Also check the logout path");
    await ended(threadId, next.turnId as string);
    const ran = await start(first);
    expect([code(ran), why(ran)]).toEqual(["STALE_SOURCE", { reason: "ran" }]);
  });

  it("forks a new worktree holding the source's files, uncommitted edits included", async () => {
    h = await Harness.start(
      { turns: [turn().text("I moved the redirect into redirect.ts.").end()] },
      { git: true, claude: { turns: [] } },
    );
    const { threadId, turnId } = await h.newThread(await h.project(), "Fix the login redirect");
    await ended(threadId, turnId as string);
    writeFileSync(join(h.projectDir, "redirect.ts"), "export const to = '/login';\n");
    const fresh = await preview(threadId);
    expect(fresh.newWorktreeAllowed).toBe(true);

    const done = started(await start(fresh, { checkout: "newWorktree" }));
    await ended(done.threadId, done.turnId);
    const target = await h.thread(done.threadId);
    const source = await h.thread(threadId);
    expect(target.checkout).toMatchObject({ kind: "worktree", setup: "done" });
    expect(target.checkout?.id).not.toBe(source.thread.checkoutId);
    const path = target.checkout?.path ?? "";
    // Git's own autocrlf applies on checkout; the content is the snapshot's.
    const moved = readFileSync(join(path, "redirect.ts"), "utf8").replace(/\r\n/g, "\n");
    expect(moved).toBe("export const to = '/login';\n");
    expect(existsSync(join(path, "README.md"))).toBe(true);
    expect(source.thread.state).toBe("open");
    expect(target.turns[0]).toMatchObject({ origin: "handoff", status: "completed" });
  });

  it("continues on the other provider in the same checkout, with the edited briefing", async () => {
    h = await Harness.start(
      { turns: [turn().text("Working on it.").sleep(30_000).end()] },
      { git: true, claude: { turns: [turn().text("Picked it up.").end()] } },
    );
    const { threadId, turnId } = await h.newThread(await h.project(), "Fix the login redirect");
    await until(async () => (await engine().turn(threadId, turnId as string)).status === "running");
    await send(threadId, "Also update the README");

    // Refused while the source runs.
    const running = await preview(threadId);
    expect(running).toMatchObject({ sourceBusy: true, sameCheckoutAllowed: false });
    expect(code(await start(running))).toBe("THREAD_BUSY");

    await h.ok("turn.stop", { threadId });
    await ended(threadId, turnId as string);
    // The queued message is held once the run before it didn't complete.
    await until(async () => (await engine().thread(threadId)).queue[0]?.state === "held");
    writeFileSync(join(h.projectDir, "redirect.ts"), "export const to = '/home';\n");
    const p = await preview(threadId);
    expect(p.briefing).toContain("Messages queued on the previous thread that were never sent:");
    expect(p.briefing).toContain("1. Also update the README");

    const briefing = `${p.briefing}\nAlso: keep the session cookie.\n`;
    const { threadId: next, turnId: firstTurn } = started(await start(p, { briefing }));
    await ended(next, firstTurn);

    const source = await h.thread(threadId);
    const target = await h.thread(next);
    expect(target.thread).toMatchObject({
      taskId: source.thread.taskId,
      label: "A2",
      checkoutId: source.thread.checkoutId,
      binding: { provider: "claude", model: "fake-opus" },
      lineage: { kind: "handoff", from: threadId, briefingDigest: sha256(briefing) },
    });
    const lineage = target.thread.lineage as Extract<Thread["lineage"], { kind: "handoff" }>;
    const snap = await h.engine.store.get("SELECT kind, tree FROM snapshots WHERE id = ?", [
      lineage.snapshotId,
    ]);
    expect(snap).toEqual({ kind: "handoff", tree: p.sourceTree });
    expect(target.turns[0]).toMatchObject({ origin: "handoff", status: "completed" });
    expect(target.items.map(summary)).toEqual([
      ["notice", "handoffIn"],
      ["user", briefing],
      ["assistant", "Picked it up."],
    ]);

    // The source is read-only, its queue went into the briefing, and the lease is free again.
    expect(source.thread.state).toBe("handedOff");
    expect(source.queue).toEqual([]);
    const out = source.items.at(-1);
    expect(out).toMatchObject({ type: "notice", notice: "handoffOut" });
    expect(out?.type === "notice" && out.text).toContain("Its queued message is in the briefing");
    expect(out?.type === "notice" && out.refs).toEqual([{ type: "thread", id: next }]);
    expect(code(await h.dispatch("turn.send", { threadId, input: { text: "more" } }))).toBe(
      "INVALID_STATE",
    );
    const lease = await h.engine.store.get("SELECT state FROM checkout_leases");
    expect(lease).toEqual({ state: "free" });
  });
});

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function summary(i: Item): [string, string] {
  if (i.type === "notice") return [i.type, i.notice];
  if (i.type === "user" || i.type === "assistant") return [i.type, i.text];
  return [i.type, ""];
}
