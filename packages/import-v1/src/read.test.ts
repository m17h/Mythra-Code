// Where each 1.x thread lands and what its history reads as, following 1.x's own rules: a chat
// stays a chat, a thread goes with the project 1.x bound it to, and a transcript 1.x deleted stays
// deleted even when its chunks are still in the file.
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { v1ChatsPath } from "./paths.ts";
import { readIndex } from "./read.ts";
import { openV1Reader } from "./reader.ts";
import { type V1Fixture, writeV1Fixture } from "./testing.ts";
import { readTranscript } from "./transcript.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
function root() {
  const r = mkdtempSync(join(tmpdir(), "mythra-v1-"));
  roots.push(r);
  return r;
}

const SITE = "C:\\Work\\Site";
const say = (role: string, text: string, timelineOrder?: number) => ({
  id: `${role}-${text}`,
  role,
  text,
  ...(timelineOrder === undefined ? {} : { timelineOrder }),
});

function fixture(v1: string): V1Fixture {
  return {
    projects: [
      { id: "p-site", name: "Site", path: SITE },
      {
        id: "p-wt",
        name: "Site wt",
        path: "C:/wt/site-1",
        worktree: { source: "p-site", branch: "b" },
      },
    ],
    threads: [
      // 1.x compared folders by slashes and case: this is Site's own folder.
      { id: "t-site", cwd: "c:/work/site/", name: "Fix login", transcript: { messages: [] } },
      { id: "t-chat", cwd: v1ChatsPath(v1), name: "Recipe ideas", provider: "openai" },
      { id: "t-bound", cwd: "C:/elsewhere", provider: "cursor" },
      { id: "t-wt", cwd: "C:/wt/site-1", provider: "openai" },
      { id: "t-lost", cwd: "C:/elsewhere" },
      { id: "t-child", cwd: SITE, parentThreadId: "t-site" },
      { id: "t-old", cwd: SITE, archived: true, name: "Old" },
      { id: "t-orphan", cwd: SITE, listed: false, transcript: { messages: [say("user", "hi")] } },
    ],
    state: {
      "kiwi.threadProjects": { "t-bound": SITE },
      "kiwi.scheduledTasks": [{ id: "s1" }, { id: "s2" }],
    },
  };
}

describe("readIndex", () => {
  it("puts chats, project threads, archived and orphaned threads where 1.x had them", () => {
    const v1 = join(root(), "com.kiwi.harness");
    const { dbPath } = writeV1Fixture(v1, fixture(v1));
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const index = readIndex(db, { dir: v1, caseless: true });
    db.close();

    expect(index.projects.map((p) => p.key)).toEqual(["p-site"]);
    const where = Object.fromEntries(index.threads.map((t) => [t.key, t.projectKey]));
    expect(where).toEqual({
      "t-site": "p-site",
      "t-chat": null,
      "t-bound": "p-site",
      "t-wt": "p-site",
      "t-old": "p-site",
      "t-orphan": "p-site",
    });
    const t = Object.fromEntries(index.threads.map((x) => [x.key, x]));
    expect(t["t-site"]).toMatchObject({ inProjectFolder: true, transcript: "claude" });
    expect(t["t-wt"]).toMatchObject({ inProjectFolder: false, transcript: null });
    expect(t["t-old"]).toMatchObject({ archived: true, title: "Old" });
    // 1.x kept `updatedAt` in seconds and `archivedAt` in ms; both come back as the same day.
    const day = new Date(Date.UTC(2026, 5, 1)).toISOString();
    expect([t["t-site"]?.updatedAt, t["t-old"]?.updatedAt]).toEqual([day, day]);
    expect(index.skipped).toEqual([
      { kind: "thread", key: "t-lost", reason: "noProject" },
      { kind: "thread", key: "t-child", reason: "subagent" },
    ]);
    expect(index.leftBehind).toEqual([{ what: "schedules", count: 2 }]);
  });
});

describe("readTranscript", () => {
  it("reads the whole-value row or newer chunks in timeline order; a deleted transcript stays deleted", () => {
    const v1 = join(root(), "com.kiwi.harness");
    const messages = [say("assistant", "second", 2), say("user", "first", 1)];
    const activities = [
      { id: "a1", kind: "command", title: "npm test", status: "failed", timelineOrder: 1.5 },
    ];
    const { dbPath } = writeV1Fixture(v1, {
      threads: [
        { id: "legacy", cwd: SITE, transcript: { messages, activities } },
        { id: "chunked", cwd: SITE, transcript: { messages, activities, store: "chunks" } },
        { id: "gone", cwd: SITE, transcript: { messages, store: "chunks" } },
      ],
    });
    const rw = new DatabaseSync(dbPath);
    rw.prepare("DELETE FROM app_state WHERE key = 'kiwi.claudeThread.gone'").run();
    rw.close();

    const db = new DatabaseSync(dbPath, { readOnly: true });
    const kinds = (id: string) =>
      readTranscript(db, "claude", id)?.entries.map(
        (e) => `${e.kind}:${"text" in e ? e.text : e.title}`,
      );
    expect(kinds("legacy")).toEqual(["user:first", "tool:npm test", "assistant:second"]);
    expect(kinds("chunked")).toEqual(kinds("legacy"));
    expect(readTranscript(db, "claude", "gone")).toBeNull();
    expect(readTranscript(db, "claude", "legacy")?.entries[1]).toMatchObject({ status: "failed" });
    db.close();
  });
});

describe("openV1Reader", () => {
  it("reads through its own thread and deletes its copy when closed", async () => {
    const r = root();
    const v1 = join(r, "com.kiwi.harness");
    writeV1Fixture(v1, fixture(v1));
    const scratch = join(r, "scratch");
    const reader = await openV1Reader({ dir: v1, scratchDir: scratch, caseless: true });
    expect(reader.index.threads).toHaveLength(6);
    expect((await reader.transcript("claude", "t-orphan"))?.entries).toHaveLength(1);
    await reader.close();
    expect(existsSync(scratch) ? readdirSync(scratch) : []).toEqual([]);
  });
});
