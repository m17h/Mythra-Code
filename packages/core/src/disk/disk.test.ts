// The disk budget on a real engine, Git and the scripted fake provider (M4.6, protocol.md §5.10b):
// what Mythra's worktrees take is measured in the background and kept across a restart, and cleanup
// removes only what's safe to remove, and says why the rest stays.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DiskFolder, DiskUsage, LandInventory } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { Harness, principal, until } from "../engine/testing/harness.ts";

const answer = turn().text("ok").end();
const MB = 1024 * 1024;

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

const usage = async (x: Harness) => (await x.snapshot<{ usage: DiskUsage }>("disk")).usage;

async function folders(x: Harness): Promise<DiskFolder[]> {
  const r = await x.engine.dispatch(principal(), { method: "disk.preview", params: {} });
  if (!r.ok) throw new Error(r.error.message);
  return (r.result as { folders: DiskFolder[] }).folders;
}

describe("the disk budget", () => {
  it("measures the worktrees Mythra made, and cleanup keeps what isn't safe to remove", async () => {
    h = await Harness.start(
      { turns: [answer, turn().text("working").sleep(60_000).end()] },
      { git: true },
    );
    const x = h;
    const projectId = await x.project();
    await x.newThread(projectId); // in the project folder: never listed, never removed
    const inWorktree = async (text: string) => {
      const { threadId } = await x.newThread(projectId, text, { kind: "newWorktree" });
      const t = await until(async () => {
        const s = await x.thread(threadId);
        return s.thread.activity === "idle" && s.checkout?.setup === "done" ? s : null;
      });
      return { threadId, path: t.checkout?.path ?? "", branch: t.checkout?.branch ?? "" };
    };
    const [committed, dirty, working] = await Promise.all([
      inWorktree("commits its work"),
      inWorktree("leaves a file"),
      inWorktree("keeps going"),
    ]);
    writeFileSync(join(committed.path, "work.txt"), "work\n");
    git(committed.path, "add", ".");
    git(committed.path, "commit", "-q", "-m", "work");
    writeFileSync(join(dirty.path, "big.bin"), Buffer.alloc(3 * MB));
    await x.ok("turn.send", { threadId: working.threadId, input: { text: "a long one" } });

    const sub = await x.engine.subscribe("disk", {}, { wake() {} });
    const measured = await until(async () => {
      const u = await usage(x);
      return u.measuredAt && u.unmeasured === 0 && !u.measuring ? u : null;
    });
    expect(measured.worktrees.count).toBe(3);
    expect(measured.worktrees.bytes).toBeGreaterThan(3 * MB);
    expect(measured.freeBytes).toBeGreaterThan(0);

    const list = await folders(x);
    const byThread = (id: string) => list.find((f) => f.threadId === id);
    expect(list).toHaveLength(3);
    expect(list[0]?.threadId).toBe(dirty.threadId); // largest first
    expect(byThread(committed.threadId)).toMatchObject({ stays: null, work: "open" });
    expect(byThread(dirty.threadId)?.stays).toBe("It has uncommitted changes (big.bin).");
    expect(byThread(working.threadId)?.stays).toBe("An agent is working in it.");

    // Something happened in it since the list was read: it stays until the user looks again.
    const c = byThread(committed.threadId);
    const stale = await x.ok<{ inventory: LandInventory }>("disk.clean", {
      worktrees: [{ checkoutId: c?.checkoutId, rev: (c?.rev ?? 0) + 1 }],
    });
    expect(stale.inventory.removed).toEqual([]);
    expect(stale.inventory.kept[0]?.detail).toMatch(/changed in it since you looked/);

    const all = list.map((f) => ({ checkoutId: f.checkoutId, rev: f.rev }));
    const r = await x.ok<{ inventory: LandInventory; freedBytes: number }>("disk.clean", {
      worktrees: all,
    });
    expect(r.inventory.removed).toEqual([
      expect.objectContaining({ kind: "worktree", label: c?.title, detail: committed.path }),
    ]);
    // Its commit is on no other branch, so the branch stays.
    expect(r.inventory.kept.map((e) => [e.kind, e.detail])).toEqual(
      expect.arrayContaining([
        ["branch", expect.any(String)],
        ["worktree", "It has uncommitted changes (big.bin)."],
        ["worktree", "An agent is working in it."],
      ]),
    );
    expect(existsSync(committed.path)).toBe(false);
    expect(existsSync(join(dirty.path, "big.bin"))).toBe(true);
    expect(existsSync(working.path)).toBe(true);
    expect(git(x.projectDir, "branch", "--list", committed.branch).trim()).not.toBe("");
    const items = (await x.thread(committed.threadId)).items;
    expect(items.at(-1)).toMatchObject({
      type: "notice",
      text: expect.stringMatching(/free disk space/),
    });

    // Committed, but on a detached HEAD: its branch wouldn't have it once the folder is gone.
    const dirtyNow = async () => (await folders(x)).find((f) => f.threadId === dirty.threadId);
    git(dirty.path, "checkout", "-q", "--detach");
    git(dirty.path, "add", ".");
    git(dirty.path, "commit", "-q", "-m", "on no branch");
    expect((await dirtyNow())?.stays).toBe("It has 1 commit that isn't on any branch.");

    // The last sizes show at once after a restart, before anything is measured again.
    sub.subscription.close();
    await x.crashAndRestart();
    const later = await usage(x);
    expect(later.worktrees).toMatchObject({ count: 2 });
    expect(later.worktrees.bytes).toBeGreaterThan(3 * MB);

    // Deleted by hand meanwhile: cleaning up records that, and it isn't listed any more.
    rmSync(dirty.path, { recursive: true, force: true });
    const gone = await dirtyNow();
    expect(gone?.stays).toBe(null);
    await x.ok("disk.clean", { worktrees: [{ checkoutId: gone?.checkoutId, rev: gone?.rev }] });
    expect(await dirtyNow()).toBe(undefined);
  });
});
