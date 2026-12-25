// Land by pull request, through `dispatch`, with a throwaway local bare repository as the remote (behind a
// GitHub URL, GIT-014) and a fake `gh`: a double click pushes once and opens one pull request; a merged
// one (squashed) fast-forwards the local base, and cleanup removes the attempt. An open pull request stays
// on the record while a later Land stops before it, and what becomes of it never counts as that Land's.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, tipOf } from "@mythra/git/testing";
import { afterEach, expect, it } from "vitest";
import { fakeGh } from "../dev/fake-gh.ts";
import {
  closeEngine,
  gateCheck,
  h,
  keptAttempt,
  land,
  landNotices,
  preview,
  settled,
  slash,
  snap,
  start,
} from "./land-fixture.ts";
import { principal } from "./test-harness.ts";

afterEach(closeEngine);

/** A local bare repository behind `https://github.com/acme/web.git` (rewritten when Git connects). */
function bareRemote(): string {
  const bare = join(h.root, "remote.git");
  git(h.root, "init", "-q", "--bare", "-b", "main", bare);
  git(bare, "config", "core.logAllRefUpdates", "always");
  const url = "https://github.com/acme/web.git";
  git(h.projectDir, "remote", "add", "origin", url);
  git(h.projectDir, "config", `url.${slash(bare)}.insteadOf`, url);
  git(h.projectDir, "push", "-q", "-u", "origin", "main");
  return bare;
}

/** GitHub's "Squash and merge", done on the bare remote through a throwaway clone. */
function squashOnRemote(bare: string, branch: string): string {
  const clone = join(h.root, `merge-${randomUUID().slice(0, 8)}`);
  git(h.root, "clone", "-q", bare, clone);
  git(clone, "merge", "-q", "--squash", `origin/${branch}`);
  git(clone, "commit", "-q", "-m", "Change the notes (#1)");
  git(clone, "push", "-q", "origin", "main");
  return tipOf(clone);
}

it("pushes once and opens one pull request for a double click; once squash-merged, main follows and the attempt goes", async () => {
  const dir = join(tmpdir(), `mythra-gh-${randomUUID().slice(0, 8)}`);
  const fake = fakeGh(dir);
  try {
    const projectId = await start({ land: { gh: fake.gh } });
    const bare = bareRemote();
    const a = await keptAttempt(projectId, { "notes.txt": "from the attempt\n" });

    const p = await preview(a.threadId);
    expect(p.pr).toEqual({
      available: true,
      reason: null,
      repo: "acme/web",
      remote: "origin",
      base: "main",
      via: "gh",
    });
    const rev = (await snap(a.threadId)).thread.rev;
    const args = { threadId: a.threadId, mode: "pr", target: "main", previewId: p.previewId };
    const click = { id: randomUUID(), expectRev: rev };
    const send = (cmd: { id: string; expectRev: number }) =>
      h.engine.dispatch(principal, { method: "land.start", params: { cmd, args } });
    // The click, its resend, and a second click from another window, all at once.
    const [first, again, other] = await Promise.all([
      send(click),
      send(click),
      send({ id: randomUUID(), expectRev: rev }),
    ]);
    type Reply = typeof first;
    const outcome = (r: Reply) =>
      r.ok
        ? (r.result as { result: { landId: string } }).result.landId
        : (r.error.data as { code: string }).code;
    // The resend gets the click's own answer; exactly one of the two clicks starts a Land.
    expect(outcome(again)).toBe(outcome(first));
    expect([first, other].filter((r) => r.ok)).toHaveLength(1);

    const open = await settled(a.threadId, "prOpen", "failed", "conflict", "checksFailed");
    expect(open.pr).toMatchObject({
      state: "open",
      number: 1,
      url: "https://github.com/acme/web/pull/1",
    });
    expect(
      git(bare, "reflog", "show", "--format=%H", `refs/heads/${a.branch}`).split("\n"),
    ).toEqual([a.kept]);
    expect(fake.calls().filter((c) => c.startsWith("pr create"))).toHaveLength(1);
    expect((await snap(a.threadId)).checkout?.lease.state).toBe("free");

    // Still open: a look changes nothing.
    const rev2 = (await snap(a.threadId)).thread.rev;
    expect(await h.ok("land.refresh", { threadId: a.threadId }, { expectRev: rev2 })).toEqual({
      state: "prOpen",
    });

    const squashed = squashOnRemote(bare, a.branch);
    fake.merge(1);
    const r = await h.ok("land.refresh", { threadId: a.threadId });
    expect(r).toEqual({ state: "landed" });
    const landed = (await snap(a.threadId)).thread.land;
    expect(landed?.baseUpdate?.state).toBe("updated");
    expect(tipOf(h.projectDir, "main")).toBe(squashed);
    expect(readFileSync(join(h.projectDir, "notes.txt"), "utf8")).toBe("from the attempt\n");
    expect(existsSync(a.dir)).toBe(false);
    expect(git(h.projectDir, "branch", "--list", a.branch)).toBe("");
    expect(landed?.inventory?.removed.map((e) => e.kind)).toEqual(["worktree", "branch"]);
    expect(landed?.inventory?.kept.map((e) => e.label)).toContain(`origin/${a.branch}`);
    expect(fake.calls().filter((c) => c.startsWith("pr create"))).toHaveLength(1);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("keeps showing the open pull request while a later Land stops before it, and never takes its merge for that Land's", async () => {
  const dir = join(tmpdir(), `mythra-gh-${randomUUID().slice(0, 8)}`);
  const fake = fakeGh(dir);
  try {
    const projectId = await start({ land: { gh: fake.gh } });
    bareRemote();
    const { threadId } = await keptAttempt(projectId, { "notes.txt": "from the attempt\n" });
    await land(threadId, "pr");
    const first = (await settled(threadId, "prOpen", "failed")).pr;
    expect(first).toMatchObject({ state: "open", number: 1 });

    const { flag } = await gateCheck(projectId);
    writeFileSync(flag, "");
    for (const mode of ["merge", "pr"] as const) {
      await land(threadId, mode);
      expect((await settled(threadId, "checksFailed", "landed", "prOpen")).pr).toEqual(first);
    }

    // It merges without what this Land was for: said, and nothing here counts as landed.
    fake.merge(1);
    expect(await h.ok("land.refresh", { threadId })).toEqual({ state: "checksFailed" });
    expect((await snap(threadId)).thread.land?.pr).toBeUndefined();
    expect((await landNotices(threadId)).at(-1)).toContain("#1 merged with this attempt's earlier");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
