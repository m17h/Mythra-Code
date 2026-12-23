// Bulk cleanup (decisions/0010, PLAN M3.30) on a real engine, Git and the scripted fake provider:
// removal takes threads and projects out of Mythra and never deletes the user's folders; a worktree
// with changes that weren't kept goes only with the user's consent; work still going on stays; and
// what was removed stays removed across a restart.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { CleanupResult, CleanupThread, Project, Thread } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { BINDING, Harness, principal, until } from "./testing/harness.ts";

const answer = turn().text("ok").end();

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

async function query<T>(x: Harness, method: string, params: unknown): Promise<T> {
  const r = await x.engine.dispatch(principal(), { method, params });
  if (!r.ok) throw new Error(`${method}: ${r.error.message}`);
  return r.result as T;
}

const preview = (x: Harness, projects: string[], threads: string[]) =>
  query<{
    projects: { id: string; rev: number; threads: CleanupThread[] }[];
    threads: CleanupThread[];
  }>(x, "cleanup.preview", { projects, threads });

const listed = async (x: Harness, archived: boolean) =>
  (await query<{ threads: Thread[] }>(x, "threads.list", { archived })).threads.map((t) => t.id);

async function idle(x: Harness, threadId: string) {
  await until(async () => (await x.thread(threadId)).thread.activity === "idle");
}

describe("bulk cleanup", () => {
  it("removes threads and their project from Mythra, never the project folder or its files", async () => {
    h = await Harness.start({ turns: [answer, answer] }, { git: true });
    const x = h;
    const projectId = await x.project();
    // The user's own work in the project folder: an untracked file and an edited tracked one.
    writeFileSync(join(x.projectDir, "mine.txt"), "not committed\n");
    writeFileSync(join(x.projectDir, "README.md"), "edited by the user\n");
    const before = readdirSync(x.projectDir).sort();
    const a = await x.newThread(projectId, "in a worktree", { kind: "newWorktree" });
    const b = await x.newThread(projectId, "in the project folder");
    await idle(x, a.threadId);
    await idle(x, b.threadId);
    const worktree = (await x.thread(a.threadId)).checkout?.path ?? "";
    expect(existsSync(worktree)).toBe(true);
    writeFileSync(join(worktree, "unkept.txt"), "an agent's change nobody kept\n");

    // The confirm step hears about the change that wasn't kept.
    const p = await preview(x, [projectId], []);
    const ta = p.projects[0]?.threads.find((t) => t.id === a.threadId);
    const tb = p.projects[0]?.threads.find((t) => t.id === b.threadId);
    expect(ta?.loses).toEqual({ kind: "changes", count: 1 });
    expect(tb?.loses).toBeUndefined();

    // Without consent the thread with the change stays, and so does its project.
    const targets = [
      { type: "thread", id: a.threadId, rev: ta?.rev },
      { type: "thread", id: b.threadId, rev: tb?.rev },
      { type: "project", id: projectId, rev: p.projects[0]?.rev },
    ];
    const first = await x.ok<CleanupResult>("cleanup.remove", { targets });
    expect(first.removed).toEqual({ projects: 0, threads: 1 });
    expect(first.notRemoved).toEqual([
      expect.objectContaining({ id: a.threadId, code: "INVALID_STATE" }),
      expect.objectContaining({ id: projectId, code: "INVALID_STATE" }),
    ]);
    expect(readFileSync(join(worktree, "unkept.txt"), "utf8")).toContain("nobody kept");

    // With it, everything goes: the worktree Mythra made, never the project folder.
    const again = await preview(x, [projectId], []);
    const second = await x.ok<CleanupResult>("cleanup.remove", {
      targets: [
        { type: "thread", id: a.threadId, rev: again.projects[0]?.threads[0]?.rev, discard: true },
        { type: "project", id: projectId, rev: again.projects[0]?.rev },
      ],
    });
    expect(second).toMatchObject({ removed: { projects: 1, threads: 1 }, notRemoved: [] });
    expect(existsSync(worktree)).toBe(false);
    expect(readdirSync(x.projectDir).sort()).toEqual(before);
    expect(readFileSync(join(x.projectDir, "mine.txt"), "utf8")).toBe("not committed\n");
    expect(readFileSync(join(x.projectDir, "README.md"), "utf8")).toBe("edited by the user\n");
    expect(existsSync(join(x.projectDir, ".git", "HEAD"))).toBe(true);

    // Nor does it leave its snapshots behind in the user's repository.
    const refs = () =>
      execFileSync("git", ["for-each-ref", "refs/mythra"], { cwd: x.projectDir, encoding: "utf8" });
    expect(refs()).not.toBe("");
    await x.engine.collectSnapshotGarbage({ minAgeMs: 0 });
    expect(refs()).toBe("");

    // Removed stays removed after a restart: never listed and never unarchived.
    await x.crashAndRestart();
    expect(await listed(x, false)).toEqual([]);
    expect(await listed(x, true)).toEqual([]);
    const { projects } = await x.snapshot<{ projects: Project[] }>("projects");
    expect(projects.some((q) => q.id === projectId)).toBe(false);
    const unarchive = await x.dispatch(
      "thread.archive",
      { threadId: b.threadId, archived: false },
      { expectRev: 1 },
    );
    expect(!unarchive.ok && unarchive.error.data.code).toBe("NOT_FOUND");
    await expect(x.thread(b.threadId)).rejects.toThrow();

    // The same folder added again is a new project: no old threads, and trust is asked for again.
    const added = await x.ok<{ projectId: string }>("project.add", { path: x.projectDir });
    expect(added.projectId).not.toBe(projectId);
    expect((await preview(x, [added.projectId], [])).projects[0]?.threads).toEqual([]);
    const now = await x.snapshot<{ projects: Project[] }>("projects");
    expect(now.projects.map((q) => [q.id, q.trusted])).toEqual([[added.projectId, false]]);
  });

  it("leaves a thread with work going on, and its project, until the work is stopped; archived threads go with their project", async () => {
    h = await Harness.start({ turns: [answer, turn().text("working").sleep(60_000).end()] });
    const x = h;
    const projectId = await x.project();
    // An archived thread isn't in the sidebar, but it's the project's too: it goes with it.
    const old = await x.newThread(projectId, "an old idea");
    await idle(x, old.threadId);
    const oldRev = (await x.thread(old.threadId)).thread.rev;
    await x.ok("thread.archive", { threadId: old.threadId, archived: true }, { expectRev: oldRev });
    // Each thread's session plays the script from its start: the long turn is the second send.
    const busy = await x.newThread(projectId, "a short job first");
    await idle(x, busy.threadId);
    await x.ok("turn.send", { threadId: busy.threadId, input: { text: "now a long one" } });
    await until(async () =>
      (await x.thread(busy.threadId)).turns.some((t) => t.status === "running"),
    );
    const p = await preview(x, [projectId], []);
    const byId = (q: typeof p, id: string) => q.projects[0]?.threads.find((t) => t.id === id);
    expect(byId(p, busy.threadId)).toMatchObject({ blocked: "running" });
    expect(byId(p, old.threadId)).toMatchObject({ state: "archived" });

    const targets = [
      { type: "thread", id: busy.threadId, rev: byId(p, busy.threadId)?.rev },
      { type: "project", id: projectId, rev: p.projects[0]?.rev },
    ];
    const id = crypto.randomUUID();
    const r = await x.ok<CleanupResult>("cleanup.remove", { targets }, { id });
    expect(r.removed).toEqual({ projects: 0, threads: 0 });
    expect(r.notRemoved.map((n) => n.code)).toEqual(["THREAD_BUSY", "INVALID_STATE"]);
    // Nothing was stopped, and a resend gets the same answer without running again.
    expect((await x.thread(busy.threadId)).turns.at(-1)?.status).toBe("running");
    const resent = await x.dispatch("cleanup.remove", { targets }, { id });
    expect(resent.ok && resent.result).toMatchObject({ duplicate: true, result: r });

    await x.ok("turn.stop", { threadId: busy.threadId });
    await idle(x, busy.threadId);
    const q = await preview(x, [projectId], []);
    const done = await x.ok<CleanupResult>("cleanup.remove", {
      targets: [
        ...(q.projects[0]?.threads ?? []).map((t) => ({ type: "thread", id: t.id, rev: t.rev })),
        { type: "project", id: projectId, rev: q.projects[0]?.rev },
      ],
    });
    expect(done).toMatchObject({ removed: { projects: 1, threads: 2 }, notRemoved: [] });
    expect(readFileSync(join(x.projectDir, "notes.txt"), "utf8")).toBe("hello\n");
  });

  it("deletes a chat's own folder without following a link out of it", async () => {
    h = await Harness.start({ turns: [answer] });
    const x = h;
    const chat = await x.ok<{ projectId: string; threadId: string }>("chat.create", {
      binding: BINDING,
      message: { text: "hello" },
    });
    await idle(x, chat.threadId);
    const folder = (await x.thread(chat.threadId)).checkout?.path ?? "";
    const outside = join(x.dataDir, "..", "elsewhere");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "someone else's file\n");
    writeFileSync(join(folder, "notes.md"), "a file the chat wrote\n");
    symlinkSync(outside, join(folder, "link"), process.platform === "win32" ? "junction" : "dir");

    const p = await preview(x, [], [chat.threadId]);
    expect(p.threads[0]?.loses).toEqual({ kind: "files", count: 2 });
    const r = await x.ok<CleanupResult>("cleanup.remove", {
      targets: [
        { type: "thread", id: chat.threadId, rev: p.threads[0]?.rev, discard: true },
        { type: "project", id: chat.projectId, rev: 0 },
      ],
    });
    expect(r.removed).toEqual({ projects: 0, threads: 1 });
    expect(r.notRemoved).toEqual([expect.objectContaining({ id: chat.projectId })]);
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("someone else's file\n");
  });
});
