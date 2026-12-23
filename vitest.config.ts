import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The first gives the run a temp folder of its own, and is the last to clean up. The second fails a
    // test file that leaves a process running, and ends the process. The third bundles the programs the
    // tests start, once, so each of them starts faster.
    globalSetup: [
      "scripts/test-temp/global-setup.mjs",
      "scripts/leak-guard/global-setup.mjs",
      "scripts/test-bundles/global-setup.mjs",
    ],
    setupFiles: ["scripts/leak-guard/setup.mjs"],
    // The whole suite has to stay under 90 s (PLAN.md section 6), and `pnpm check` enforces that.
    // The per-test limit is the one hang detector: test waits poll engine state with no clock of
    // their own (the `until` helpers), because Git and processes run several times slower when the
    // machine is busy.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // The engine, core, Git and exec tests drive real Git repositories, worktrees and processes.
    // Windows starts only so many processes a second however many cores there are, so past about ten
    // workers each test just gets slower (with one per core, single tests took 30 s on a quiet PC),
    // and other agents' checks need room too.
    // Vitest starts the slowest files first, so the heavy files lead and the cheap ones fill in.
    maxWorkers: Number(process.env.MYTHRA_TEST_WORKERS ?? 10),
    // Flaky tests are deleted or quarantined the same day, never retried.
    retry: 0,
    // Vitest empties CSS files; this one's text is read by apps/web's theme/fontFaces.ts.
    css: { include: [/fonts\.css/] },
    projects: [
      {
        test: {
          name: "node",
          include: [
            "apps/*/src/**/*.test.ts",
            "packages/*/src/**/*.test.{ts,tsx}",
            "scripts/**/*.test.mjs",
          ],
          // Files share the workers, and the setup file gives each one a clean start in them.
          isolate: false,
          setupFiles: ["./vitest.setup.ts"],
        },
      },
      {
        test: {
          // The tests that need a page are the `.test.tsx` files of apps/web. Each gets a page
          // and modules of its own (a VM context), because listeners and React outlive a file. They
          // run after the others, and only compute, so a worker for every other core does finish sooner.
          name: "web",
          include: ["apps/web/src/**/*.test.tsx"],
          sequence: { groupOrder: 1 },
          pool: "vmThreads",
          maxWorkers: 16,
        },
      },
    ],
  },
});
