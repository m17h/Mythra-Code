// A provider's program updated while Mythra runs: the provider is looked at again once, when the new
// file has settled, or its new models stay hidden until a restart (CLAUDE-081).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderId } from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import { ProgramWatch } from "./program-watch.ts";

const dir = mkdtempSync(join(tmpdir(), "mythra-watch-"));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("looks at a provider again once its replaced program has settled", async () => {
  const program = join(dir, "claude.exe");
  writeFileSync(program, "old");
  const refreshed: ProviderId[] = [];
  const watch = new ProgramWatch({
    providers: ["claude", "codex"],
    pathOf: (id) => (id === "claude" ? program : undefined),
    refresh: async (id) => void refreshed.push(id),
    onError: () => {},
  });
  await watch.check();
  await watch.check();
  expect(refreshed).toEqual([]);

  writeFileSync(program, "half of the ne");
  await watch.check();
  writeFileSync(program, "the whole new program");
  await watch.check();
  expect(refreshed).toEqual([]);
  await watch.check();
  expect(refreshed).toEqual(["claude"]);
  await watch.check();
  expect(refreshed).toEqual(["claude"]);
});
