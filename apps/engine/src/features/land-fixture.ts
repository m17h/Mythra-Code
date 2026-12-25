// What the Land tests share (land*.test.ts): an engine whose agent waits for the test to make its edits, an
// attempt that's kept, and a Land up to where it settles.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, tipOf } from "@mythra/git/testing";
import type { Item, LandMine, LandPreview, LandRecord, ThreadSnapshot } from "@mythra/protocol";
import { FeatureHarness, type HarnessOptions, until } from "./test-harness.ts";

/** The engine of the test that runs now, from its `start`. */
export let h: FeatureHarness;

export const closeEngine = async () => {
  await h?.close();
};

export const slash = (p: string) => p.replaceAll("\\", "/");

/** One turn that waits for an approval, so the test makes the agent's edits meanwhile. */
const editing: NonNullable<HarnessOptions["claude"]> = {
  turns: [
    {
      steps: [
        { op: "approval", id: "a1", title: "Edit files?" },
        { op: "text", text: "done" },
      ],
    },
  ],
};

export async function start(o: HarnessOptions = {}) {
  h = await FeatureHarness.start({ git: true, claude: editing, ...o });
  return h.project();
}

export async function snap(threadId: string): Promise<ThreadSnapshot> {
  return (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

/** A worktree attempt whose agent writes `files`, kept: the Receipt's tree, committed. */
export async function keptAttempt(
  projectId: string,
  files: Record<string, string>,
  beforeKeep?: (dir: string) => void,
) {
  const { threadId } = await h.ok<{ threadId: string }>("thread.create", {
    projectId,
    binding: { provider: "claude", model: "fake-model", permissionMode: "ask" },
    checkout: { kind: "newWorktree" },
    message: { text: "Change the notes" },
  });
  const req = await until(async () =>
    (await snap(threadId)).requests.find((r) => r.state === "open"),
  );
  const dir = (await snap(threadId)).checkout?.path ?? "";
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  await h.ok(
    "request.answer",
    { requestId: req.id, answer: { kind: "approval", optionId: "allow" } },
    { expectRev: req.rev },
  );
  const receipt = await until(async () => (await snap(threadId)).latestReceipt);
  beforeKeep?.(dir);
  const kept = await h.ok<{ commit: string }>(
    "attempt.keep",
    { threadId, receiptId: receipt.id, message: "Change the notes\n\nKept from the attempt." },
    { expectRev: (await snap(threadId)).thread.rev },
  );
  const branch = (await snap(threadId)).checkout?.branch ?? "";
  return { threadId, dir, branch, kept: kept.commit };
}

export const preview = (threadId: string) => h.query<LandPreview>("land.preview", { threadId });

export async function land(threadId: string, mode: "merge" | "pr", mine?: LandMine) {
  const p = await preview(threadId);
  const args = { threadId, mode, target: p.target, previewId: p.previewId, mine };
  return h.ok<{ landId: string }>("land.start", args, {
    expectRev: (await snap(threadId)).thread.rev,
  });
}

/** Waits until the thread's Land settles in one of `states`. */
export const settled = (threadId: string, ...states: LandRecord["state"][]) =>
  until(async () => {
    const l = (await snap(threadId)).thread.land;
    return l && states.includes(l.state) ? l : null;
  });

export const landNotices = async (threadId: string) =>
  (await snap(threadId)).items
    .filter((i): i is Extract<Item, { type: "notice" }> => i.type === "notice")
    .filter((i) => i.notice === "land")
    .map((i) => i.text);

/** Everything Land could change: every ref, both folders' HEAD, index and status. */
export function gitState(project: string, worktree: string) {
  const one = (dir: string) => ({
    head: tipOf(dir),
    index: git(dir, "ls-files", "-s"),
    status: git(dir, "status", "--porcelain", "--untracked-files=all"),
  });
  return {
    refs: git(project, "for-each-ref", "--format=%(refname) %(objectname)"),
    project: one(project),
    worktree: one(worktree),
  };
}

/**
 * An approved check that waits while `hold` exists, fails while `flag` exists and, while `scratch`
 * exists, writes a file.
 */
export async function gateCheck(projectId: string) {
  const flag = join(h.root, "fail.flag");
  const scratch = join(h.root, "scratch.flag");
  const hold = join(h.root, "hold.flag");
  const script = join(h.root, "gate.js");
  writeFileSync(
    script,
    [
      "const fs = require('fs');",
      `while (fs.existsSync(${JSON.stringify(hold)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);`,
      `if (fs.existsSync(${JSON.stringify(scratch)})) fs.writeFileSync('scratch.txt', 'left behind\\n');`,
      `process.exit(fs.existsSync(${JSON.stringify(flag)}) ? 1 : 0);`,
    ].join("\n"),
  );
  await h.ok("checks.save", {
    projectId,
    draft: {
      name: "gate",
      command: `"${slash(process.execPath)}" "${slash(script)}"`,
      kind: "candidate",
    },
  });
  return { flag, scratch, hold };
}
