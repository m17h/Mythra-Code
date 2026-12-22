// The run leak-guard.test.mjs starts: the guard around four small test files. Three of them share
// one worker, in the order of their names, as most of this repository's files do.
import { defineConfig } from "vitest/config";
import { BaseSequencer } from "vitest/node";

class ByName extends BaseSequencer {
  async sort(files) {
    return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  }
}

export default defineConfig({
  test: {
    root: import.meta.dirname,
    globalSetup: ["../global-setup.mjs"],
    setupFiles: ["../setup.mjs"],
    maxWorkers: 1,
    cache: false,
    sequence: { sequencer: ByName },
    projects: [
      { test: { name: "alone", include: ["crash.fixture.mjs"] } },
      {
        test: {
          name: "shared",
          include: ["*.fixture.mjs"],
          exclude: ["crash.fixture.mjs"],
          isolate: false,
        },
      },
    ],
  },
});
