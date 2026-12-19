import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "apps/*/src/**/*.test.{ts,tsx}",
      "packages/*/src/**/*.test.{ts,tsx}",
      "scripts/**/*.test.mjs",
    ],
    environment: "node",
    // The whole suite has to stay under 90 s (PLAN.md section 6); one slow test is a bug.
    testTimeout: 10_000,
    hookTimeout: 10_000,
    // Flaky tests are deleted or quarantined the same day, never retried.
    retry: 0,
  },
});
