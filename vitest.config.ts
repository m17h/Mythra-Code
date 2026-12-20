import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "apps/*/src/**/*.test.{ts,tsx}",
      "packages/*/src/**/*.test.{ts,tsx}",
      "scripts/**/*.test.mjs",
    ],
    environment: "node",
    // The whole suite has to stay under 90 s (PLAN.md section 6), and `pnpm check` enforces that.
    // The per-test limit only catches hangs: the engine tests drive real git repos and processes,
    // take 2-4 s alone, and run several times slower when the full suite shares a busy machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Flaky tests are deleted or quarantined the same day, never retried.
    retry: 0,
  },
});
