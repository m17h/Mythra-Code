import { defineConfig } from "vitest/config";
import { SlowFirst } from "./scripts/test-order/slow-first.ts";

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
    // The engine, core, Git and exec tests drive real Git repositories, worktrees and processes, and
    // starting those is what a run's time goes on. Windows starts only so many a second however many
    // cores there are (its virus scanner looks at each one, on four or five of them), so past about ten
    // at a time each just takes longer. Not every test is starting one all the time, so twelve workers
    // keep that many going: 15 are no faster, 18 double the time of every test, and 9 are slower. What
    // makes the run faster is starting fewer processes.
    // Vitest starts the slowest files first, so the heavy files lead and the cheap ones fill in
    // (`SlowFirst` does so in a new checkout too).
    maxWorkers: Number(process.env.MYTHRA_TEST_WORKERS ?? 12),
    sequence: { sequencer: SlowFirst },
    // Flaky tests are deleted or quarantined the same day, never retried.
    retry: 0,
    // Vitest empties CSS files, but not the fonts (apps/web's theme/fontFaces.ts reads them) and what a test reads as text.
    css: { include: [/fonts\.css/, /\.module\.css\?raw/] },
    projects: [
      {
        test: {
          name: "node",
          include: [
            "apps/*/src/**/*.test.ts",
            "packages/*/src/**/*.test.{ts,tsx}",
            "services/*/src/**/*.test.ts",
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
          // run beside the others (`SlowFirst`), so in processes of their own: a thread is part of the test
          // run's process, and the leak guard would take every other worker for something it left behind.
          name: "web",
          include: ["apps/web/src/**/*.test.tsx"],
          pool: "vmForks",
        },
      },
    ],
  },
});
