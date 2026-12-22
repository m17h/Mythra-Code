import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Fails a test file that leaves a process running, and ends the process.
    globalSetup: ["scripts/leak-guard/global-setup.mjs"],
    setupFiles: ["scripts/leak-guard/setup.mjs"],
    // The whole suite has to stay under 90 s (PLAN.md section 6), and `pnpm check` enforces that.
    // The per-test limit is the one hang detector: test waits poll engine state with no clock of
    // their own (the `until` helpers), because Git and processes run several times slower when the
    // machine is busy.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // The engine, core, Git and exec tests drive real Git repositories, worktrees and processes.
    // With a worker per core (31 here) they slowed each other so much that single tests took 30 s
    // on a quiet PC; a few workers finish sooner, and leave room for the other agents' checks.
    // Vitest starts the slowest files first, so the heavy files lead and the cheap ones fill in.
    maxWorkers: Number(process.env.MYTHRA_TEST_WORKERS ?? 8),
    // Flaky tests are deleted or quarantined the same day, never retried.
    retry: 0,
    // Vitest runs the projects in the order of their names, so the heavy one comes first.
    projects: [
      {
        test: {
          name: "node",
          include: [
            "apps/*/src/**/*.test.{ts,tsx}",
            "packages/*/src/**/*.test.{ts,tsx}",
            "scripts/**/*.test.mjs",
          ],
          exclude: [...configDefaults.exclude, "apps/web/**"],
          // Files share the workers, and the setup file gives each one a clean start in them.
          isolate: false,
          setupFiles: ["./vitest.setup.ts"],
        },
      },
      {
        test: {
          // A process per file: these tests share a page, whose listeners and React outlive a file.
          name: "web",
          include: ["apps/web/src/**/*.test.{ts,tsx}"],
          // Vitest empties CSS files; this one's text is read by theme/fontFaces.ts.
          css: { include: [/fonts\.css/] },
        },
      },
    ],
  },
});
