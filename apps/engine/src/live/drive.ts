// Helpers for driving a live engine through the client store: wait on turns, requests, items and
// Run sessions as the engine reports them (never inferred from timing).
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EntityOf, MythraClient } from "@mythra/client";
import { until } from "../testing/engine-process.ts";

export type Turn = EntityOf<"turn">;
export type Item = EntityOf<"item">;
export type Req = EntityOf<"request">;

export const CLAUDE = {
  provider: "claude" as const,
  model: "haiku",
  effort: "low",
  permissionMode: "default",
};
export const CODEX = {
  provider: "codex" as const,
  model: "gpt-6-luna",
  effort: "low",
  permissionMode: "ask",
};

export const TERMINAL = new Set(["completed", "failed", "interrupted", "cancelled", "abandoned"]);

export function state(c: MythraClient) {
  return c.store.getSnapshot();
}

export function turnOf(c: MythraClient, id: string): Turn | undefined {
  return state(c).entities.turn.get(id);
}

export function itemsOf(c: MythraClient, threadId: string): Item[] {
  return [...state(c).entities.item.values()]
    .filter((i) => i.threadId === threadId)
    .sort((a, b) => Number(a.seq) - Number(b.seq));
}

export function requestsOf(c: MythraClient, threadId: string): Req[] {
  return [...state(c).entities.request.values()].filter((r) => r.threadId === threadId);
}

export function waitTurn(
  c: MythraClient,
  id: string,
  pred: (t: Turn) => boolean,
  ms: number,
  what: string,
): Promise<Turn> {
  return until(
    () => {
      const t = turnOf(c, id);
      return t && pred(t) ? t : null;
    },
    ms,
    what,
  );
}

export function waitEnded(c: MythraClient, id: string, ms = 180_000): Promise<Turn> {
  return waitTurn(
    c,
    id,
    (t) => TERMINAL.has(String(t.status)) || t.status === "unresolved",
    ms,
    `turn ${id} to end`,
  );
}

export function waitReady(c: MythraClient): Promise<unknown> {
  return until(() => state(c).connection.phase === "ready", 15_000, "the client to be ready");
}

export function assistantText(c: MythraClient, threadId: string, turnId?: string): string {
  return itemsOf(c, threadId)
    .filter((i) => i.type === "assistant" && (!turnId || i.turnId === turnId))
    .map((i) => String((i as { text?: string }).text ?? ""))
    .join("\n");
}

/** A temp Git repo with one commit. */
export function makeRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "# live smoke\n");
  const git = (...a: string[]) =>
    execFileSync("git", ["-c", "user.name=smoke", "-c", "user.email=smoke@example.invalid", ...a], {
      cwd: dir,
    });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

export function summarize(c: MythraClient, threadId: string): string {
  return itemsOf(c, threadId)
    .map((i) => {
      const x = i as Record<string, unknown>;
      const body =
        i.type === "tool"
          ? `${x.tool}:${x.status} ${String(x.title ?? "").slice(0, 60)}`
          : i.type === "notice"
            ? `${x.notice}: ${String(x.text ?? "").slice(0, 80)}`
            : String(x.text ?? x.requestId ?? "").slice(0, 80);
      return `  #${i.seq} ${i.type} ${body.replace(/\s+/g, " ")}`;
    })
    .join("\n");
}
