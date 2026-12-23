// Snapshot ref GC (PLAN §2): through dispatch with the fake provider and a temp Git repository.
// Guards the two ways it could lose data: removing a ref something still needs (a Receipt, a task
// base, a live thread's check), and removing refs another engine on the same repository pinned. And
// that a check's snapshots do go, which they didn't while their refs named no engine.
import { execFileSync } from "node:child_process";
import type { CheckRun, ThreadSnapshot } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

let h: FeatureHarness;
afterEach(async () => {
  await h?.close();
});

const git = (cwd: string, args: string[], o: { input?: string; env?: object } = {}): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    input: o.input ?? "",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", ...o.env },
  }).trim();

const PREFIX = "refs/mythra/snapshots/";

describe("snapshot ref GC", () => {
  it("removes only this engine's unreferenced refs, never a Receipt's or a task base's", async () => {
    h = await FeatureHarness.start({ git: true });
    const dir = h.projectDir;
    const projectId = await h.project();
    // It leaves a file behind, so the tree after it is one no turn ever had.
    const command = `node -e "require('fs').writeFileSync('left.txt', 'x')"`;
    const draft = { name: "leaves a file", command, kind: "candidate" };
    await h.ok("checks.save", { projectId, draft });
    const { threadId } = await h.thread(projectId, "codex", "hello");
    const snap = async () =>
      (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
    const receipt = await until(async () => (await snap()).latestReceipt);
    const run = await until(async () => {
      const r: CheckRun | undefined = (await snap()).checkRuns[0];
      return r?.status === "passed" ? r : null;
    });
    await h.engine.settle();
    const base = await h.engine.store.get<{ tree: string }>(
      "SELECT tree FROM snapshots WHERE id = ?",
      [receipt.baseSnapshotId],
    );
    const needed = new Set([receipt.tree, base?.tree]);
    const own = `${PREFIX}${h.engine.hostId}.`;
    const refs = () =>
      git(dir, ["for-each-ref", "--format=%(refname) %(tree)", PREFIX])
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split(" ") as [string, string]);
    // The engine's own snapshots are scoped to it.
    expect(refs().some(([r, t]) => r.startsWith(own) && t === receipt.tree)).toBe(true);
    const afterCheck = () =>
      refs().filter(([r, t]) => r.startsWith(`${own}checks/`) && t === run.treeAfter);
    expect(run.mutated).toBe(true);
    expect(afterCheck()).toHaveLength(1);

    // Refs whose tree nothing references: an old and a fresh one of ours, an old one another
    // engine pinned in the same repository, and ones from before refs named an owner: a turn's, which that
    // engine's database may need, and a check's, old and fresh.
    const orphanTree = git(dir, ["hash-object", "-w", "--stdin"], { input: "orphan\n" });
    const tree = git(dir, ["mktree"], { input: `100644 blob ${orphanTree}\torphan.txt\n` });
    const commit = (old: boolean) =>
      git(dir, ["commit-tree", tree, "-m", "orphan"], {
        env: old ? { GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" } : {},
      });
    const orphans = {
      old: `${own}turnEnd/orphan-old`,
      young: `${own}turnEnd/orphan-young`,
      foreign: `${PREFIX}hst_another.turnEnd/x`,
      legacy: `${PREFIX}turnEnd/legacy`,
      check: `${PREFIX}checks/legacy-old`,
      freshCheck: `${PREFIX}checks/legacy-young`,
    };
    git(dir, ["update-ref", orphans.old, commit(true)]);
    git(dir, ["update-ref", orphans.young, commit(false)]);
    git(dir, ["update-ref", orphans.foreign, commit(true)]);
    git(dir, ["update-ref", orphans.legacy, commit(true)]);
    git(dir, ["update-ref", orphans.check, commit(true)]);
    git(dir, ["update-ref", orphans.freshCheck, commit(false)]);

    // A fresh ref may belong to a snapshot whose row isn't committed yet: it stays.
    expect(await h.engine.collectSnapshotGarbage()).toEqual({ deleted: 2 });
    const after = refs().map(([r]) => r);
    expect(after).not.toContain(orphans.old);
    expect(after).not.toContain(orphans.check);
    // However old, what a live thread's check left stays.
    await h.engine.collectSnapshotGarbage({ minAgeMs: 0 });
    expect(afterCheck()).toHaveLength(1);

    // Archived, the thread no longer protects its checkout's snapshots, nor its checks'; its Receipt
    // still does.
    await h.ok(
      "thread.archive",
      { threadId, archived: true },
      { expectRev: (await snap()).thread.rev },
    );
    await h.engine.collectSnapshotGarbage({ minAgeMs: 0 });
    const left = refs();
    const names = left.map(([r]) => r);
    expect(names).not.toContain(orphans.young);
    expect(names).toEqual(
      expect.arrayContaining([orphans.foreign, orphans.legacy, orphans.freshCheck]),
    );
    expect(afterCheck()).toEqual([]);
    const ours = left.filter(([r]) => r.startsWith(own));
    expect(ours.every(([, t]) => needed.has(t))).toBe(true);
    for (const t of needed) expect(ours.some(([, tr]) => tr === t)).toBe(true);
  });
});
