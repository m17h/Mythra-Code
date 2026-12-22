// The run leak-guard.test.mjs starts: the guard around three small test files.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["*.fixture.mjs"],
    globalSetup: ["../global-setup.mjs"],
    setupFiles: ["../setup.mjs"],
  },
});
