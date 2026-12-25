// The order of a run in a new checkout. Vitest starts the files that took longest last time first, but a
// new checkout has no last time: then it goes by file size, and small files that take long (they kill
// engines) start last and are waited for alone. So the slow files lead by name there, slowest first.
// A file that is gone does no harm here, and one that is missing only starts later.
//
// Vitest also puts one project's files after the other's. The page tests need workers of another kind, so
// they'd all wait for the last of the others to end, and most workers with them: 3 to 4 s of every run.
// Here they come as soon as the first slow files are taken: whichever worker is free first does most of
// them. All together, because a worker ends when the next file in line is the other kind's.
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const SLOW = [
  "apps/engine/src/features/remotes.test.ts",
  "apps/engine/src/features/land-mine.test.ts",
  "apps/engine/src/features/land.test.ts",
  "packages/git/src/own-changes.test.ts",
  "apps/engine/src/github/network.test.ts",
  "apps/engine/src/features/land-locks.test.ts",
  "apps/engine/src/features/review.test.ts",
  "apps/engine/src/features/plans.test.ts",
  "packages/git/src/worktrees.test.ts",
  "apps/engine/src/features/github.test.ts",
  "apps/engine/src/features/repro.test.ts",
  "apps/engine/src/features/undo.test.ts",
  "packages/git/src/land.test.ts",
  "packages/git/src/snapshots.test.ts",
  "packages/core/src/engine/project-git.test.ts",
  "apps/engine/src/mcp/mcp.test.ts",
  "apps/engine/src/kill-provider.test.ts",
  "apps/engine/src/features/land-pr.test.ts",
  "apps/engine/src/features/criteria.test.ts",
  "apps/engine/src/mcp/followups.test.ts",
  "apps/engine/src/features/checks.test.ts",
  "apps/engine/src/mcp/lease-group.test.ts",
  "apps/engine/src/lifecycle.test.ts",
  "apps/engine/src/mcp/child-requests.test.ts",
  "apps/engine/src/kill-shell.test.ts",
  "apps/engine/src/mcp/restart.test.ts",
  "apps/engine/src/features/program-updates.test.ts",
  "packages/core/src/engine/project-create.test.ts",
  "scripts/leak-guard/leak-guard.test.mjs",
  "packages/core/src/engine/engine.test.ts",
  "packages/git/src/start.test.ts",
  "apps/engine/src/kill-reopen-land.test.ts",
  "packages/core/src/handoff/handoff.test.ts",
  "packages/provider-codex/src/session.test.ts",
  "apps/engine/src/features/second-opinion.test.ts",
  "apps/engine/src/features/agent-context.test.ts",
  "apps/engine/src/features/findings.test.ts",
  "packages/provider-claude/src/contract.test.ts",
  "packages/provider-kit/src/fake/fake.contract.test.ts",
  "apps/engine/src/ws/ws.test.ts",
  "apps/engine/src/mcp/followup-checks.test.ts",
  "packages/core/src/visuals/visuals.test.ts",
  "packages/core/src/engine/provider-faults.test.ts",
  "packages/git/src/lfs.test.ts",
  "packages/core/src/engine/holds.test.ts",
];

export class SlowFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await this.#slowFirst(files);
    const pages = sorted.filter((f) => f.project.name === "web");
    const others = sorted.filter((f) => f.project.name !== "web");
    others.splice(this.ctx.config.maxWorkers, 0, ...pages);
    return others;
  }

  async #slowFirst(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    if (files.some((f) => this.ctx.cache.getTestSpecificationResult(f))) return sorted;
    const rank = (f: TestSpecification) => {
      const at = SLOW.indexOf(relative(this.ctx.config.root, f.moduleId).replaceAll("\\", "/"));
      return at < 0 ? SLOW.length : at;
    };
    return sorted.sort((a, b) => rank(a) - rank(b));
  }
}
