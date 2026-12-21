// CODEX-056 on the composed engine: managed worktrees and chats' folders go beside the user-only
// state folder, never inside it. Codex's Windows sandbox can't read the state folder (0001 §2.7),
// and a sandboxed command whose working folder sits below a folder the sandbox can't read starts in
// `C:\`. Settings an older engine saved hold its default, the state folder's own `worktrees`; that
// follows too.
import { execFileSync } from "node:child_process";
import { isAbsolute, join, relative } from "node:path";
import type { Settings } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { enginePaths } from "./bootstrap/index.ts";
import {
  BINDING,
  ok,
  removeHome,
  startTestEngine,
  type TestEngine,
  threadOf,
  until,
} from "./test-support.ts";

let running: TestEngine | null = null;
afterEach(async () => {
  if (!running) return;
  await running.stop();
  removeHome(running.home);
  running = null;
});

const within = (dir: string, p: string) => {
  const r = relative(dir, p);
  return r !== "" && !r.startsWith("..") && !isAbsolute(r);
};

function commitAll(dir: string): void {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      stdio: "pipe",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "a");
}

describe("managed worktrees (CODEX-056)", () => {
  it("go beside the state folder, also when saved settings name the old default", async () => {
    const e = await startTestEngine({ script: { turns: [] } });
    running = e;
    const { home, worktrees } = enginePaths(e.home);
    await ok(e, "settings.update", { patch: { worktrees: { root: join(home, "worktrees") } } }, 0);
    const read = (await e.composed.engine.snapshot("settings")).snapshot as { settings: Settings };
    expect(read.settings.worktrees.root).toBe(worktrees);

    commitAll(e.projectDir);
    const { projectId } = await ok(e, "project.add", { path: e.projectDir });
    const { threadId } = await ok<{ threadId: string }>(e, "thread.create", {
      projectId,
      binding: BINDING,
      checkout: { kind: "newWorktree" },
    });
    const checkout = await until(async () => {
      const c = (await threadOf(e, threadId)).checkout;
      return c?.setup === "done" || c?.setup === "failed" ? c : null;
    });
    expect(checkout.setup).toBe("done");
    const path = checkout.path ?? "";
    expect(within(worktrees, path)).toBe(true);
    expect(within(home, path)).toBe(false);
  });
});

describe("chat folders (CODEX-056)", () => {
  it("go beside the state folder, one per chat, and the agent works in its own", async () => {
    const e = await startTestEngine({
      script: {
        turns: [
          {
            steps: [
              { op: "text", text: "hi" },
              { op: "end", status: "completed" },
            ],
          },
        ],
      },
    });
    running = e;
    const { home, chats } = enginePaths(e.home);
    const { threadId } = await ok<{ threadId: string }>(e, "chat.create", {
      binding: BINDING,
      message: { text: "What is a monad?" },
    });
    await until(async () =>
      (await threadOf(e, threadId)).turns.find((t) => t.status === "completed"),
    );
    const path = (await threadOf(e, threadId)).checkout?.path ?? "";
    expect(within(chats, path)).toBe(true);
    expect(within(home, path)).toBe(false);
  });
});
