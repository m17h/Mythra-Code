// What the perf harness measures against, written once per run folder: eight threads that can stream
// (the first is the long one), a sidebar of idle threads, a 10,000-message history put straight into
// the store (through the pipeline it would take minutes), and a usage history the size of a real one.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BlobStore, blobRef, engine as core, insertRow, type Write } from "@mythra/core";
import {
  type BlobRef,
  type Item,
  type Principal,
  Scope,
  type ThreadSnapshot,
  type Turn,
} from "@mythra/protocol";
import { samplePng } from "../sample-png.ts";
import { paragraph, type Rng, reply, rng, toolPath, visual } from "./content.ts";

const PRINCIPAL: Principal = { id: "local:perf", kind: "local", scopes: [...Scope.options] };

const MESSAGES = 10_000;
const PER_TURN = 10;
const IDLE_THREADS = 30;
const USAGE_REQUESTS = 244_000;
const USAGE_DAYS = 285;

export const BIG_TITLE = "Rework the billing pipeline";
/** An ordinary thread of one turn: what opening the long one is compared with. */
export const SMALL_TITLE = "Add a dark mode toggle";
const TITLES = [
  BIG_TITLE,
  SMALL_TITLE,
  "Fix the flaky login test",
  "Rate limit the public API",
  "Upgrade dependencies",
  "Split the settings page",
  "Cache the search results",
  "Write the release notes",
];

export type Engine = core.Engine;

export async function call<T = unknown>(
  e: Engine,
  method: string,
  args: unknown,
  expectRev?: number,
): Promise<T> {
  const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
  const r = await e.dispatch(PRINCIPAL, { method, params: { cmd, args } });
  if (!r.ok) throw new Error(`perf: ${method}: ${r.error.message}`);
  return (r.result as { result: T }).result;
}

export async function threadOf(e: Engine, threadId: string): Promise<ThreadSnapshot> {
  return (await e.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

/** Polls engine state until it holds; the harness's own step limits are the hang detector. */
export async function until(done: () => Promise<boolean>): Promise<void> {
  while (!(await done())) await new Promise((r) => setTimeout(r, 50));
}

async function project(e: Engine, dir: string): Promise<string> {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "README.md"), "# Perf sample\n");
  writeFileSync(join(dir, "src", "index.ts"), "export const ready = true;\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "perf@example.invalid");
  git("config", "user.name", "Perf");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "Initial commit");
  const { projectId } = await call<{ projectId: string }>(e, "project.add", { path: dir });
  const row = await e.store.get<{ rev: number }>("SELECT rev FROM projects WHERE id = ?", [
    projectId,
  ]);
  await call(e, "project.trust", { projectId, trusted: true }, row?.rev);
  return projectId;
}

/** Everything a run needs. Returns the streaming threads, the long one first. */
export async function seed(e: Engine, projectsDir: string, dataDir: string): Promise<string[]> {
  // No Windows toasts and no first-run setup while it measures.
  const s = await e.store.get<{ rev: number }>("SELECT rev FROM settings WHERE id = 1");
  const patch = {
    notifications: { enabled: false },
    onboarding: { state: "finished" },
  };
  await call(e, "settings.update", { patch }, s?.rev ?? 0);
  const projects = [
    await project(e, join(projectsDir, "acme-web")),
    await project(e, join(projectsDir, "billing-api")),
  ];
  const binding = (n: number) =>
    n % 2 === 0
      ? { provider: "codex", model: "gpt-6.3-astra", permissionMode: "ask" }
      : { provider: "claude", model: "opus", permissionMode: "ask" };
  for (let i = 0; i < IDLE_THREADS; i++) {
    await call(e, "thread.create", {
      projectId: projects[i % 2],
      title: `Idle thread ${i + 1}`,
      binding: binding(i),
      checkout: { kind: "projectFolder" },
    });
  }
  const ids: string[] = [];
  for (const [i, title] of TITLES.entries()) {
    const { threadId } = await call<{ threadId: string }>(e, "thread.create", {
      projectId: projects[i % 2],
      title,
      binding: binding(i),
      // A checkout each, so all eight can run at once.
      checkout: { kind: "newWorktree" },
      message: { text: `${title}. Keep the change small and run the tests.` },
    });
    ids.push(threadId);
    await until(async () => (await threadOf(e, threadId)).thread.latestReceiptId !== null);
    // Seen by the user, as it were: the app opens on the Inbox instead when something there is new.
    const { thread } = await threadOf(e, threadId);
    const receiptId = thread.latestReceiptId;
    await call(e, "attempt.markReviewed", { threadId, receiptId }, thread.rev);
  }
  await fillThread(e, ids[0] as string, dataDir);
  await fillUsage(e);
  return ids;
}

/** A user message, reasoning, a read, an edit and a command, four replies, then a visual or a fifth. */
function turnItems(r: Rng, n: number, png: BlobRef) {
  const tool = (kind: "read" | "edit" | "command", extra: object) => ({
    type: "tool" as const,
    tool: kind,
    status: "done" as const,
    title: `${kind} ${n}`,
    ...extra,
  });
  const say = (k: number) => ({
    type: "assistant" as const,
    text: reply(r, n * 5 + k),
    streaming: false,
  });
  const show = visual(r, n / 5);
  return [
    { type: "user" as const, text: paragraph(r, 1 + (n % 3)), attachments: [], origin: "user" },
    { type: "reasoning" as const, text: paragraph(r, 2 + (n % 4)), streaming: false },
    say(0),
    tool("read", { paths: [toolPath(r)] }),
    tool("edit", { paths: [toolPath(r)] }),
    say(1),
    tool("command", { command: { cmd: "pnpm test", exitCode: n % 9 === 0 ? 1 : 0 } }),
    say(2),
    n % 5 !== 0
      ? say(3)
      : n % 25 === 0
        ? {
            type: "image" as const,
            source: "screenshot" as const,
            mime: "image/png" as const,
            blob: png,
            width: 480,
            height: 270,
            alt: "The page after the change",
          }
        : { type: "visual" as const, ...show, size: Buffer.byteLength(show.content) },
    say(4),
  ];
}

/** 1,000 finished turns of ten items each, dated before now, after the thread's own first turn. */
async function fillThread(e: Engine, threadId: string, dataDir: string): Promise<void> {
  const snap = await threadOf(e, threadId);
  const template = snap.turns[0] as Turn;
  const { receiptId: _r, startSnapshotId: _s, endSnapshotId: _e, ...turnBase } = template;
  const top = await e.store.get<{ n: number }>(
    "SELECT max(seq) AS n FROM items WHERE thread_id = ?",
    [threadId],
  );
  const blobs = new BlobStore(join(dataDir, "blobs"));
  const stored = await blobs.put(Buffer.from(samplePng(), "base64"));
  const png: BlobRef = { ...stored, mime: "image/png" };
  const ids = core.ulidIds();
  const r = rng(76);
  const start = Date.now() - 3 * 24 * 3_600_000;
  let seq = top?.n ?? 0;
  let writes: Write[] = [];
  const flush = async () => {
    await e.store.transact({ writes });
    writes = [];
  };
  for (let n = 0; n < MESSAGES / PER_TURN; n++) {
    const at = (offset: number) => new Date(start + (n * 60 + offset) * 1000).toISOString();
    const items = turnItems(r, n, png);
    const turn: Turn = {
      ...turnBase,
      id: ids.next("TurnId"),
      rev: 0,
      seq: template.seq + 1 + n,
      input: { ...template.input, text: (items[0] as { text: string }).text },
      createdAt: at(0),
      startedAt: at(0),
      endedAt: at(48),
    };
    writes.push(
      insertRow("turns", {
        id: turn.id,
        rev: 0,
        thread_id: threadId,
        seq: turn.seq,
        status: turn.status,
        delivery: turn.delivery,
        origin: turn.origin,
        runtime_generation: turn.runtime.generation,
        created_at: turn.createdAt,
        started_at: at(0),
        ended_at: at(48),
        doc: turn,
      }),
    );
    for (const [k, part] of items.entries()) {
      const id = ids.next("ItemId");
      const item = { ...part, id, threadId, turnId: turn.id, seq: ++seq, at: at(k * 5) } as Item;
      writes.push(
        insertRow("items", {
          id,
          thread_id: threadId,
          turn_id: turn.id,
          seq: item.seq,
          type: item.type,
          at: item.at,
          doc: item,
        }),
      );
      const words = core.indexText(item);
      if (words) writes.push(words);
      if (item.type === "image") writes.push(blobRef(png.digest, "item", id, item.at, "image/png"));
    }
    if (writes.length > 1000) await flush();
  }
  await flush();
}

/**
 * Requests over 285 days, denser lately, in 2,000 sessions, 40 folders and 9 models. Ids are
 * scrambled as the real ones are (a hash), so rows near in time are far apart in the table.
 */
async function fillUsage(e: Engine): Promise<void> {
  const now = Date.now();
  await e.store.transact({
    writes: [
      {
        sql: `INSERT INTO usage_history_folders (id, path, project)
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40)
          SELECT i, 'C:/perf/project-' || i, 'C:/perf/project-' || i FROM n`,
      },
      {
        sql: `INSERT INTO usage_history_sessions (id, session)
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          SELECT i, 'perf-session-' || i FROM n`,
      },
      {
        sql: `INSERT INTO usage_history (id, at, provider, model, folder_id, session_id, input,
              output, cache_read, cache_write, cache_write_long, reasoning)
          WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ? - 1)
          SELECT (i * 2654435761) % 4294967296,
            CAST(? - ? * 86400000.0 * (1 - i * 1.0 / ?) * (1 - i * 1.0 / ?) AS INTEGER),
            CASE WHEN (i / 122) % 2 = 0 THEN 'claude' ELSE 'codex' END,
            CASE WHEN (i / 122) % 2 = 0
              THEN json_extract('["claude-opus-5","claude-sonnet-5","claude-haiku-5","claude-opus-4-5","claude-sonnet-4-5"]', '$[' || ((i / 40) % 5) || ']')
              ELSE json_extract('["gpt-6.3-astra","gpt-6-luna","gpt-5.5-codex","gpt-5.2-codex"]', '$[' || ((i / 40) % 4) || ']') END,
            1 + (i / 122) % 40, 1 + (i / 122) % 2000,
            200 + i % 1900, 50 + i % 900, 20000 + (i * 37) % 90000, i % 4000, 0, i % 300
          FROM n`,
        params: [USAGE_REQUESTS, now, USAGE_DAYS, USAGE_REQUESTS, USAGE_REQUESTS],
      },
    ],
  });
}
