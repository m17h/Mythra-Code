// The 1.x import (PLAN M7.1) on a real engine, with small synthetic 1.x databases: it runs once by
// itself and never brings anything in twice, a chat stays a chat, what the user removed with bulk
// cleanup never comes back, and a damaged or locked 1.x database fails with a reason while the
// engine starts and works. 1.x's file is the same byte for byte afterwards.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { v1ChatsPath, v1DbPath } from "@mythra/import-v1";
import { type V1Fixture, writeV1Fixture } from "@mythra/import-v1/testing";
import { Item, type OldDataStatus, type Project, Thread } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { Harness, principal, until } from "../engine/testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const msg = (id: string, role: string, text: string, timelineOrder: number) => ({
  id,
  role,
  text,
  timelineOrder,
});

function fixture(root: string): V1Fixture {
  const site = join(root, "project");
  const gone = join(root, "gone");
  return {
    projects: [
      { id: "p-site", name: "Site", path: site },
      { id: "p-gone", name: "Gone", path: gone },
    ],
    threads: [
      {
        id: "t-site",
        cwd: site,
        name: "Fix login",
        provider: "claude",
        transcript: {
          messages: [
            msg("m1", "user", "Please fix the login", 1),
            msg("m2", "assistant", "Fixed it.", 3),
          ],
          activities: [{ id: "a1", kind: "command", title: "npm test", timelineOrder: 2 }],
        },
      },
      {
        id: "t-chat",
        cwd: v1ChatsPath(join(root, "v1")),
        name: "Recipe ideas",
        provider: "openai",
      },
      { id: "t-gone", cwd: gone, name: "Old work", provider: "openai" },
      { id: "t-child", cwd: site, parentThreadId: "t-site" },
      { id: "t-lost", cwd: join(root, "elsewhere") },
    ],
  };
}

/** An engine whose first start finds `f` as 1.x's data (written before it boots). */
function start(f: (root: string) => V1Fixture | "damaged") {
  return Harness.start(
    { turns: [] },
    {
      oldData: (root) => {
        const dir = join(root, "v1");
        const data = f(root);
        if (data === "damaged") {
          writeV1Fixture(dir, {});
          writeFileSync(v1DbPath(dir), Buffer.alloc(8192, 0x5a));
        } else writeV1Fixture(dir, data);
        return { dir, caseless: process.platform === "win32" };
      },
    },
  );
}

const status = async (x: Harness) =>
  (await x.snapshot<{ status: OldDataStatus }>("oldData")).status;

/** Waits for the `n`th run to end (runs are rows of `imports`). */
async function ended(x: Harness, n: number): Promise<OldDataStatus> {
  await until(async () => {
    const row = await x.engine.store.get<{ n: number }>(
      "SELECT count(*) AS n FROM imports WHERE state <> 'running'",
    );
    return Number(row?.n) >= n && !(await status(x)).running;
  });
  return status(x);
}

async function query<T>(x: Harness, method: string, params: unknown): Promise<T> {
  const r = await x.engine.dispatch(principal(), { method, params });
  if (!r.ok) throw new Error(`${method}: ${r.error.message}`);
  return r.result as T;
}

const projects = async (x: Harness) =>
  (await x.snapshot<{ projects: Project[] }>("projects")).projects;

async function imported(x: Harness): Promise<Thread[]> {
  const rows = await x.engine.store.all<{ doc: string }>(
    "SELECT doc FROM threads WHERE json_extract(doc, '$.importedFrom') IS NOT NULL",
  );
  return rows.map((r) => Thread.parse(JSON.parse(r.doc)));
}

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("the 1.x import", () => {
  it("runs once by itself: projects, chats as chats, threads with their history, nothing twice", async () => {
    h = await start(fixture);
    const x = h;
    const v1 = x.oldData?.dir ?? "";
    const before = { hash: digest(v1DbPath(v1)), files: readdirSync(v1) };
    const s = await ended(x, 1);
    expect(s.lastRun).toMatchObject({
      outcome: "done",
      added: { projects: 2, chats: 1, threads: 2 },
    });
    expect(s.lastRun?.skipped).toEqual(
      expect.arrayContaining([
        { kind: "thread", reason: "subagent", count: 1 },
        { kind: "thread", reason: "noProject", count: 1 },
      ]),
    );
    expect(s.imported).toEqual({ projects: 2, chats: 1, threads: 2 });
    // 1.x's data is exactly as it was: same bytes, nothing made beside it.
    expect(digest(v1DbPath(v1))).toBe(before.hash);
    expect(readdirSync(v1)).toEqual(before.files);

    // A 1.x chat is a chat: a thread of the chats project, never of a project of the user's.
    const all = await projects(x);
    const chats = all.find((p) => p.builtin === "chats");
    const threads = await imported(x);
    const byOrigin = Object.fromEntries(threads.map((t) => [t.importedFrom, t]));
    expect(byOrigin["v1:t-chat"]?.projectId).toBe(chats?.id);
    expect(all.find((p) => p.importedFrom === "v1:p-gone")?.state).toBe("missing");

    // A Claude thread from the project's own folder keeps its session for resume; its history is
    // display-only turns and items.
    const site = byOrigin["v1:t-site"];
    expect(site?.providerSession?.sessionId).toBe("t-site");
    const snap = await x.thread(site?.id ?? "");
    expect(snap.items.map((i) => Item.parse(i).type)).toEqual([
      "notice",
      "user",
      "tool",
      "assistant",
    ]);
    expect(snap.turns.map((t) => t.status)).toEqual(["completed"]);

    // A restart doesn't import again, and running it again brings nothing in twice.
    await x.engine.close();
    await x.boot();
    const runs = await x.engine.store.get<{ n: number }>("SELECT count(*) AS n FROM imports");
    expect(Number(runs?.n)).toBe(1);
    expect(await x.ok("oldData.import", {})).toEqual({ started: true });
    const again = await ended(x, 2);
    expect(again.lastRun?.added).toEqual({ projects: 0, chats: 0, threads: 0 });
    expect((await imported(x)).length).toBe(3);
    expect((await projects(x)).length).toBe(all.length);
  });

  it("never brings back a thread, chat or project the user removed", async () => {
    h = await start(fixture);
    const x = h;
    await ended(x, 1);
    const byOrigin = Object.fromEntries((await imported(x)).map((t) => [t.importedFrom, t]));
    const gone = (await projects(x)).find((p) => p.importedFrom === "v1:p-gone");
    const preview = await query<{
      projects: { id: string; rev: number; threads: { id: string; rev: number }[] }[];
      threads: { id: string; rev: number }[];
    }>(x, "cleanup.preview", {
      projects: [gone?.id],
      threads: [byOrigin["v1:t-site"]?.id, byOrigin["v1:t-chat"]?.id],
    });
    const targets = [
      ...preview.threads.map((t) => ({ type: "thread", id: t.id, rev: t.rev, discard: true })),
      ...preview.projects.flatMap((p) => [
        ...p.threads.map((t) => ({ type: "thread", id: t.id, rev: t.rev, discard: true })),
        { type: "project", id: p.id, rev: p.rev },
      ]),
    ];
    const removed = await x.ok<{ removed: { projects: number; threads: number } }>(
      "cleanup.remove",
      { targets },
    );
    expect(removed.removed).toEqual({ projects: 1, threads: 3 });

    expect(await x.ok("oldData.import", {})).toEqual({ started: true });
    const s = await ended(x, 2);
    expect(s.lastRun?.added).toEqual({ projects: 0, chats: 0, threads: 0 });
    expect(s.lastRun?.skipped).toEqual(
      expect.arrayContaining([
        { kind: "project", reason: "removed", count: 1 },
        { kind: "chat", reason: "removed", count: 1 },
        { kind: "thread", reason: "removed", count: 2 },
      ]),
    );
    expect(s.imported).toEqual({ projects: 1, chats: 0, threads: 0 });
    // Nothing new was made: the removed rows are still the only ones from 1.x.
    expect((await imported(x)).length).toBe(3);
    expect((await projects(x)).filter((p) => p.importedFrom === "v1:p-gone")).toEqual([]);
  });

  it("fails with a reason on a damaged 1.x database, and the engine starts and works", async () => {
    h = await start(() => "damaged");
    const x = h;
    const s = await ended(x, 1);
    expect(s.lastRun).toMatchObject({
      outcome: "failed",
      added: { projects: 0, chats: 0, threads: 0 },
    });
    expect(s.lastRun?.error).toMatch(/damaged/);
    expect(await x.project()).toMatch(/^prj_/);
  });
});
