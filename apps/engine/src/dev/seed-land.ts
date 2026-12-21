// The UI dev harness's Land scenes (M4.8). acme-web gets a GitHub URL that Git rewrites to a local
// bare repository in the run folder, so pushes never leave this PC, and gh is the fake in
// fake-gh.ts. Kept attempts: one landed (worktree and branch cleaned up), one stopped on a
// conflict with main, one with its pull request open, and one ready to land; and one in
// billing-api, which has no remote, ready to merge only.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { engine } from "@mythra/core";
import { type Principal, Scope, type ThreadSnapshot } from "@mythra/protocol";
import type { RoutedSlot } from "./routed-adapter.ts";

/** The fake provider's slots, as seed.ts holds them. */
type Slots = Record<"codex" | "claude", { slot: RoutedSlot; model: string }>;

const PRINCIPAL: Principal = { id: "local:dev-ui", kind: "local", scopes: [...Scope.options] };
const NO_AUTH = { billing: "unknown", label: "", fingerprint: "" } as const;
const GITHUB = "https://github.com/acme/web.git";

interface Scene {
  e: engine.Engine;
  slots: Slots;
  projectId: string;
  dir: string;
  log: (line: string) => void;
  /** billing-api: no remote, so its pull request choice is unavailable, with the reason. */
  api: { projectId: string; dir: string };
}

export async function seedLand(s: Scene): Promise<void> {
  const git = (...args: string[]) => run(s.dir, args);
  const bare = join(dirname(dirname(s.dir)), "remotes", "acme-web.git");
  mkdirSync(dirname(bare), { recursive: true });
  run(dirname(bare), ["init", "-q", "--bare", "-b", "main", bare]);
  git("remote", "add", "origin", GITHUB);
  git("config", `url.${bare.replaceAll("\\", "/")}.insteadOf`, GITHUB);
  git("push", "-q", "-u", "origin", "main");

  const landed = await kept(s, "claude", "Tighten the header spacing", {
    "src/components/Header.tsx":
      'export function Header() {\n  return <header className="header header--compact">Acme</header>;\n}\n',
  });
  await land(s, landed, "merge");

  const conflict = await kept(s, "codex", "Rename the theme modes", {
    "src/theme.ts":
      'export type Mode = "day" | "night" | "auto";\n\nexport let mode: Mode = "auto";\n',
  });
  writeFileSync(
    join(s.dir, "src/theme.ts"),
    'export type Mode = "light" | "dark" | "system" | "contrast";\n\nexport let mode: Mode = "system";\n',
  );
  git("commit", "-q", "-am", "Add a high-contrast mode");
  git("push", "-q", "origin", "main");
  await land(s, conflict, "merge");

  const pr = await kept(s, "claude", "Show the build number in the footer", {
    "src/components/Footer.tsx":
      "export function Footer({ build }: { build: string }) {\n  return <footer>Build {build}</footer>;\n}\n",
  });
  await land(s, pr, "pr");

  await kept({ ...s, ...s.api }, "claude", "Validate invoice quantities", {
    "src/invoice.ts":
      "export interface Invoice {\n  id: string;\n  lines: { unitPrice: number; quantity: number }[];\n}\n\nexport const validQuantity = (q: number) => Number.isInteger(q) && q > 0;\n",
  });

  await kept(s, "codex", "Add a sign-out button", {
    "src/components/SignOut.tsx":
      'export function SignOut() {\n  return <button type="button">Sign out</button>;\n}\n',
    "src/components/Header.tsx":
      'import { SignOut } from "./SignOut";\n\nexport function Header() {\n  return (\n    <header className="header header--compact">\n      Acme <SignOut />\n    </header>\n  );\n}\n',
  });
}

/** A worktree attempt whose agent edits `files` (written while it waits to be allowed), kept. */
async function kept(
  s: Scene,
  provider: keyof Slots,
  title: string,
  files: Record<string, string>,
): Promise<string> {
  const { slot, model } = s.slots[provider];
  const modes = slot.adapter.capabilities(model, NO_AUTH).permissionModes;
  const permissionMode = modes.find((m) => m.level === "ask")?.id ?? "ask";
  const opened = slot.next({
    turns: [
      {
        steps: [
          { op: "approval", id: "a1", title: `Edit ${Object.keys(files).join(", ")}` },
          { op: "text", text: `Done: ${title.toLowerCase()}.` },
        ],
      },
    ],
  });
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title,
    binding: { provider, model, permissionMode },
    checkout: { kind: "newWorktree" },
    message: { text: `${title}. Keep the change small.` },
  });
  await opened;
  const open = await poll(s.e, threadId, (t) => t.requests.find((r) => r.state === "open"));
  const dir = (await snap(s.e, threadId)).checkout?.path ?? "";
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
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
  const rev = (await snap(s.e, threadId)).thread.rev;
  await ok(s.e, "attempt.keep", { threadId, receiptId: receipt.id, message: title }, rev);
  s.log(`seeded: ${title} (kept) /projects/${s.projectId}/threads/${threadId}/receipt`);
  return threadId;
}

async function land(s: Scene, threadId: string, mode: "merge" | "pr"): Promise<void> {
  const r = await s.e.dispatch(PRINCIPAL, { method: "land.preview", params: { threadId } });
  if (!r.ok) throw new Error(`seed: land.preview: ${r.error.message}`);
  const p = r.result as { target: string; previewId: string };
  const rev = (await snap(s.e, threadId)).thread.rev;
  const args = { threadId, mode, target: p.target, previewId: p.previewId };
  await ok(s.e, "land.start", args, rev);
  const settled = await poll(s.e, threadId, (t) => {
    const l = t.thread.land;
    return l && l.state !== "checking" && l.state !== "landing" ? l : null;
  });
  s.log(`seeded: Land ${mode} → ${settled.state}`);
}

function run(cwd: string, args: string[]): string {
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
  const end = Date.now() + 30_000;
  for (;;) {
    const v = pick(await snap(e, threadId));
    if (v) return v;
    if (Date.now() > end) throw new Error(`seed: ${threadId} never got there`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export async function ok<T = unknown>(
  e: engine.Engine,
  method: string,
  args: unknown,
  expectRev?: number,
): Promise<T> {
  const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
  const r = await e.dispatch(PRINCIPAL, { method, params: { cmd, args } });
  if (!r.ok) throw new Error(`seed: ${method}: ${r.error.message}`);
  return (r.result as { result: T }).result;
}
