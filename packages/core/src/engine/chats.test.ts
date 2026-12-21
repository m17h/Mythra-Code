// Chats (decisions/0010, PLAN M3.27) on a real engine and the scripted fake provider: each chat
// works in its own folder, outside the data folder, in the one chats project the engine keeps; a
// chat never gets a project tool, and the chats project can't become a project of the user's.
import { existsSync, rmSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { HandoffPreview, Project } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { BINDING, Harness, principal, until } from "./testing/harness.ts";

const answer = {
  steps: [{ op: "text", text: "ok" } as const, { op: "end", status: "completed" } as const],
};

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const inside = (dir: string, p: string) => {
  const r = relative(dir, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

interface Made {
  projectId: string;
  threadId: string;
  turnId: string | null;
}

async function chat(x: Harness, text: string): Promise<Made> {
  return x.ok<Made>("chat.create", { binding: BINDING, message: { text } });
}

async function completed(x: Harness, threadId: string, n = 1) {
  await until(
    async () =>
      (await x.thread(threadId)).turns.filter((t) => t.status === "completed").length >= n,
  );
}

describe("chats", () => {
  it("each chat works in its own folder outside the data folder, in one chats project", async () => {
    h = await Harness.start({ turns: [answer, answer] });
    const x = h;
    // Two at once: the global lane makes the chats project once (the unique index backs it up).
    const [a, b] = await Promise.all([chat(x, "What is a monad?"), chat(x, "And a functor?")]);
    expect(a.projectId).toBe(b.projectId);
    const { projects } = await x.snapshot<{ projects: Project[] }>("projects");
    const chats = projects.filter((p) => p.builtin === "chats");
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({ id: a.projectId, kind: "folder", trusted: false });

    await completed(x, a.threadId);
    await completed(x, b.threadId);
    const ca = (await x.thread(a.threadId)).checkout;
    const cb = (await x.thread(b.threadId)).checkout;
    expect(ca?.kind).toBe("conversationOnly");
    expect(ca?.path).not.toBe(cb?.path);
    for (const c of [ca, cb]) {
      const path = c?.path ?? "";
      expect(existsSync(path)).toBe(true);
      expect(inside(chats[0]?.path ?? "", path)).toBe(true);
      expect(inside(x.dataDir, path)).toBe(false);
      // The provider ran in the chat's own folder.
      expect(x.counts.cwds).toContain(path);
    }
  });

  it("makes a deleted chat folder again before the next turn", async () => {
    h = await Harness.start({ turns: [answer, answer] });
    const x = h;
    const a = await chat(x, "first");
    await completed(x, a.threadId);
    const path = (await x.thread(a.threadId)).checkout?.path ?? "";
    // Someone deletes it by hand while the engine is stopped (a session's process holds it open).
    await x.engine.close();
    await until(() => {
      try {
        rmSync(path, { recursive: true, force: true });
        return !existsSync(path);
      } catch {
        return false;
      }
    });
    await x.boot();
    await x.ok("turn.send", { threadId: a.threadId, input: { text: "second" } });
    await completed(x, a.threadId, 2);
    expect(existsSync(path)).toBe(true);
  });

  it("refuses every project tool for a chat and its project, with one calm reason", async () => {
    h = await Harness.start({ turns: [answer] });
    const x = h;
    const { projectId, threadId } = await chat(x, "hello");
    await completed(x, threadId);
    const refused: [string, unknown][] = [
      ["thread.create", { projectId, binding: BINDING, checkout: { kind: "projectFolder" } }],
      ["project.update", { projectId, patch: { name: "Mine" } }],
      ["project.trust", { projectId, trusted: true }],
      ["project.remove", { projectId }],
      ["runConfig.set", { projectId, run: "pnpm dev", beforeEachRun: null }],
      ["runSession.start", { threadId }],
      ["checks.save", { projectId, draft: { name: "t", command: "pnpm test", kind: "candidate" } }],
      ["checks.run", { threadId }],
      ["terminal.open", { threadId, cols: 80, rows: 24 }],
      [
        "instructions.write",
        { projectId, relPath: "AGENTS.md", text: "x", expectedRevision: null },
      ],
    ];
    for (const [method, args] of refused) {
      const r = await x.dispatch(method, args, { expectRev: 0 });
      expect(r.ok, method).toBe(false);
      if (r.ok) continue;
      expect(r.error.data.code, method).toBe("INVALID_STATE");
      expect(r.error.message, method).toMatch(/chat/i);
    }
    // The chat itself still works: rename, another message, archive.
    const rev = (await x.thread(threadId)).thread.rev;
    await x.ok("thread.update", { threadId, title: "Hello" }, { expectRev: rev });
    const last = (await x.thread(threadId)).thread.rev;
    await x.ok("thread.archive", { threadId, archived: true }, { expectRev: last });
  });

  it("hands a chat off to another provider in the same folder, with no worktree offered", async () => {
    h = await Harness.start({ turns: [answer] }, { claude: { turns: [answer] } });
    const x = h;
    const a = await chat(x, "What is a monad?");
    await completed(x, a.threadId);
    const target = { provider: "claude", model: "fake-opus", permissionMode: "ask" } as const;
    const r = await x.engine.dispatch(principal(), {
      method: "handoff.preview",
      params: { sourceThreadId: a.threadId, target },
    });
    if (!r.ok) throw new Error(r.error.message);
    const p = r.result as HandoffPreview;
    expect(p).toMatchObject({ sameCheckoutAllowed: true, newWorktreeAllowed: false });
    const rev = (await x.thread(a.threadId)).thread.rev;
    const next = await x.ok<{ threadId: string }>(
      "handoff.start",
      {
        sourceThreadId: a.threadId,
        previewId: p.previewId,
        sourceTree: p.sourceTree,
        briefing: p.briefing,
        target,
        checkout: "same",
      },
      { expectRev: rev },
    );
    await completed(x, next.threadId);
    const moved = await x.thread(next.threadId);
    expect(moved.thread.projectId).toBe(a.projectId);
    expect(moved.checkout?.path).toBe((await x.thread(a.threadId)).checkout?.path);
  });

  it("never adopts the chats folder, or a folder in it, as a project", async () => {
    h = await Harness.start({ turns: [answer] });
    const x = h;
    const { threadId } = await chat(x, "hello");
    await completed(x, threadId);
    const path = (await x.thread(threadId)).checkout?.path ?? "";
    const r = await x.dispatch("project.add", { path });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/chats/);
  });
});
