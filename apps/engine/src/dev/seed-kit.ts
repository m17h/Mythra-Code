// What seed.ts and its scenes (the other seed-*.ts files) share: a sample project in Git, commands sent as the user, waiting on what the engine reports, and an attempt taken from its
// agent's edits to kept or landed.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { engine } from "@mythra/core";
import {
  type Criterion,
  type DeskEntry,
  type Principal,
  Scope,
  type SnapshotOf,
  type ThreadSnapshot,
} from "@mythra/protocol";
import type { FakeTurn } from "@mythra/provider-kit";
import type { RoutedSlot } from "./routed-adapter.ts";

/** The fake provider's slots. */
export type Slots = Record<"codex" | "claude", { slot: RoutedSlot; model: string }>;

const PRINCIPAL: Principal = { id: "local:dev-ui", kind: "local", scopes: [...Scope.options] };
const NO_AUTH = { billing: "unknown", label: "", fingerprint: "" } as const;

export interface Scene {
  e: engine.Engine;
  slots: Slots;
  projectId: string;
  dir: string;
  log: (line: string) => void;
}

/** A binding on the slot's model, in its own mode of that level (mode ids are provider-native). */
export function bindingAt(
  s: Pick<Scene, "slots">,
  provider: keyof Slots,
  level: "ask" | "autoEdit",
) {
  const { slot, model } = s.slots[provider];
  const modes = slot.adapter.capabilities(model, NO_AUTH).permissionModes;
  return { provider, model, permissionMode: modes.find((m) => m.level === level)?.id ?? "ask" };
}

export const askFirst = (s: Pick<Scene, "slots">, provider: keyof Slots) =>
  bindingAt(s, provider, "ask");

/** Writes `files` in a new Git repository at `dir` and adds it as a project, trusted unless told not to. */
export async function addProject(
  e: engine.Engine,
  dir: string,
  files: Record<string, string>,
  o: { commit?: string; trusted?: boolean } = {},
): Promise<string> {
  writeFiles(dir, files);
  run(dir, ["init", "-q", "-b", "main"]);
  run(dir, ["config", "user.email", "dev-ui@example.invalid"]);
  run(dir, ["config", "user.name", "Dev UI"]);
  run(dir, ["config", "commit.gpgsign", "false"]);
  run(dir, ["add", "."]);
  run(dir, ["commit", "-q", "-m", o.commit ?? "Initial commit"]);
  const { projectId } = await ok<{ projectId: string }>(e, "project.add", { path: dir });
  if (o.trusted === false) return projectId; // as a project the user just added
  const row = await e.store.get<{ rev: number }>("SELECT rev FROM projects WHERE id = ?", [
    projectId,
  ]);
  await ok(e, "project.trust", { projectId, trusted: true }, row?.rev);
  return projectId;
}

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
}

/** Edits `files`: the turn waits to be allowed, so the scene can write them as its agent would. */
export function editTurn(title: string, files: Record<string, string>): FakeTurn {
  return {
    steps: [
      { op: "approval", id: "a1", title: `Edit ${Object.keys(files).join(", ")}` },
      { op: "text", text: `Done: ${title.charAt(0).toLowerCase()}${title.slice(1)}.` },
    ],
  };
}

/** Writes the waiting turn's files in its worktree and allows it; `keep` is the attempt's commit. */
export async function finish(
  s: Scene,
  threadId: string,
  title: string,
  files: Record<string, string>,
  keep = true,
): Promise<void> {
  const open = await poll(s.e, threadId, (t) => t.requests.find((r) => r.state === "open"));
  const dir = (await snap(s.e, threadId)).checkout?.path ?? "";
  writeFiles(dir, files);
  const allow = open.options.find((o) => o.kind === "allow")?.id ?? "allow";
  await ok(
    s.e,
    "request.answer",
    { requestId: open.id, answer: { kind: "approval", optionId: allow } },
    open.rev,
  );
  const receipt = await poll(s.e, threadId, (t) =>
    t.turns.some((x) => x.status === "completed") ? t.latestReceipt : null,
  );
  if (!keep) return s.log(`seeded: ${title} (ready to review)`);
  const rev = (await snap(s.e, threadId)).thread.rev;
  await ok(s.e, "attempt.keep", { threadId, receiptId: receipt.id, message: title }, rev);
  s.log(`seeded: ${title} (kept) /projects/${s.projectId}/threads/${threadId}/receipt`);
}

export async function land(
  s: Scene,
  threadId: string,
  mode: "merge" | "pr",
  tickPlan = false,
): Promise<void> {
  const p = await ask<{ target: string; previewId: string }>(s.e, "land.preview", { threadId });
  const rev = (await snap(s.e, threadId)).thread.rev;
  const args = { threadId, mode, target: p.target, previewId: p.previewId };
  await ok(s.e, "land.start", { ...args, ...(tickPlan ? { tickPlan } : {}) }, rev);
  const settled = await poll(s.e, threadId, (t) => {
    const l = t.thread.land;
    return l && l.state !== "checking" && l.state !== "landing" ? l : null;
  });
  s.log(`seeded: Land ${mode} → ${settled.state}`);
}

/** Pins a criterion on the thread's task, as the user would. */
export async function pin(
  s: Pick<Scene, "e">,
  threadId: string,
  draft: object,
): Promise<Criterion> {
  const { taskId } = (await snap(s.e, threadId)).thread;
  const now = async () => (await s.e.snapshot("task", { taskId })).snapshot as SnapshotOf<"task">;
  const { rev } = (await now()).task;
  const args = { taskId, ...draft };
  const { criterionId } = await ok<{ criterionId: string }>(s.e, "criteria.pin", args, rev);
  return (await now()).criteria.find((c) => c.id === criterionId) as Criterion;
}

export async function runChecks(
  s: Pick<Scene, "e">,
  threadId: string,
  criteria: Criterion[],
): Promise<void> {
  const checkIds = criteria.flatMap((c) => c.checkId ?? []);
  await ok(s.e, "checks.run", { threadId, checkIds });
  const ended = new Set(["passed", "failed", "errored", "timedOut"]);
  await poll(s.e, threadId, (t) =>
    checkIds.every((id) => t.checkRuns.some((r) => r.checkId === id && ended.has(r.status))),
  );
}

export async function signOff(s: Pick<Scene, "e">, threadId: string, c: Criterion): Promise<void> {
  const tree = await liveTree(s, threadId);
  await ok(s.e, "criteria.signOff", { criterionId: c.id, threadId, tree }, c.rev);
}

export async function liveTree(s: Pick<Scene, "e">, threadId: string): Promise<string> {
  return (await ask<{ tree: string }>(s.e, "checkout.liveTree", { threadId })).tree;
}

export function run(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
  });
}

export async function snap(e: engine.Engine, threadId: string): Promise<ThreadSnapshot> {
  return (await e.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

export async function poll<T>(
  e: engine.Engine,
  threadId: string,
  pick: (s: ThreadSnapshot) => T | null | undefined,
): Promise<T> {
  return until(threadId, async () => pick(await snap(e, threadId)));
}

/** Waits for what `look` finds; `what` names it if it never comes. */
export async function until<T>(
  what: string,
  look: () => Promise<T | null | undefined>,
): Promise<T> {
  const end = Date.now() + 30_000;
  for (;;) {
    const v = await look();
    if (v) return v;
    if (Date.now() > end) throw new Error(`seed: never got there: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A query's answer. */
export async function ask<T>(e: engine.Engine, method: string, params: unknown): Promise<T> {
  const r = await e.dispatch(PRINCIPAL, { method, params });
  if (!r.ok) throw new Error(`seed: ${method}: ${r.error.message}`);
  return r.result as T;
}

export async function ok<T = unknown>(
  e: engine.Engine,
  method: string,
  args: unknown,
  expectRev?: number,
): Promise<T> {
  const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
  return (await ask<{ result: T }>(e, method, { cmd, args })).result;
}

/** Finished work the user hasn't got to yet. */
const UNSEEN = new Set([
  "Add a dark mode toggle",
  "How should we name feature flags?",
  "Rate limit the public API",
]);

/** The user has been through what finished, but for a few: an Inbox as it is on a working day. */
export async function lookAround(e: engine.Engine): Promise<void> {
  const { entries } = (await e.snapshot("desk")).snapshot as { entries: DeskEntry[] };
  for (const { kind, title, threadId } of entries) {
    if (kind === "finished" && !UNSEEN.has(title)) await ok(e, "thread.seen", { threadId });
  }
}
