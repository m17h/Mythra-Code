// The guard exists to fail a test run, so this starts one (fixtures/): a file whose worker dies with
// a process running; and, in one worker, a file whose cleanup throws, a file that orphans a process
// and a tidy file. Every process they start holds a connection to this test, so "it is gone" is that
// connection closing.
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, it } from "vitest";
import { binPath, runNode } from "../lib/proc.mjs";

const config = join(import.meta.dirname, "fixtures", "vitest.config.mjs");

it.skipIf(process.platform !== "win32")(
  "fails the files that leave a process running, says which test started it, and ends it",
  async () => {
    const closed = [];
    const server = createServer((s) => {
      closed.push(new Promise((done) => s.on("error", () => {}).once("close", done)));
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    try {
      const run = await runNode([binPath("vitest"), "run", "--config", config], {
        timeoutMs: 25_000,
        env: {
          ...process.env,
          NO_COLOR: "1",
          LEAK_TEST_PORT: String(server.address().port),
          MYTHRA_LEAK_GRACE_MS: "300",
        },
      });

      // The tidy one passed, though the two before it in its worker left something; the fourth is an
      // error, its worker died.
      expect(run.output).toMatch(/Test Files\s+2 failed \| 1 passed \(4\)/);
      expect(run.output).toMatch(
        /This test file left a process running[\s\S]*node\s+hold\.mjs \d+ .*\n\s*started by the test "ends the shell, but not what runs below it"/,
      );
      // The shell may still be there too, or have ended with the worker.
      for (const file of ["broken-cleanup", "crash"]) {
        const said = `${file}\\.fixture\\.mjs never finished, and left (a process|2 processes) running.*\\n(.*cmd.*\\n)?\\s*node\\s+hold\\.mjs`;
        expect(run.output).toMatch(new RegExp(said));
      }
      expect(run.code).toBe(1);
      expect(closed).toHaveLength(4);
      await Promise.all(closed);
    } finally {
      server.close();
    }
  },
);
