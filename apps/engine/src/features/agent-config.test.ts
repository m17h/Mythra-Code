// A cloned repository can't give its agents Full access (decisions/0018): what its file asks for is
// reported, not applied, and the user's choice in Mythra is kept outside the repository.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResultOf } from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness } from "./test-harness.ts";

let h: FeatureHarness;
afterEach(async () => {
  await h?.close();
});

it("applies a loose access level only once the user chose it here", async () => {
  h = await FeatureHarness.start();
  const projectId = await h.project();
  const get = () => h.query<ResultOf<"projectConfig.get">>("projectConfig.get", { projectId });
  const update = async (patch: object) =>
    h.ok("projectConfig.update", {
      projectId,
      patch,
      expectedRevision: (await get()).file.revision,
    });
  const repoAsks = (access: string) => {
    mkdirSync(join(h.projectDir, ".mythra"), { recursive: true });
    writeFileSync(join(h.projectDir, ".mythra", "project.json"), JSON.stringify({ access }));
  };

  repoAsks("full");
  expect((await get()).resolved).toMatchObject({
    effective: { access: "ask" },
    refusedAccess: "full",
  });
  // Changing something else doesn't accept it.
  await update({ subagents: { maxActiveChildren: 2 } });
  expect((await get()).resolved.refusedAccess).toBe("full");

  await update({ access: "autoEdit" });
  let now = await get();
  expect(now.personal.layer).toEqual({ access: "autoEdit" });
  expect(now.resolved.effective.access).toBe("autoEdit");
  // A pull that asks for more gets no more.
  repoAsks("full");
  expect((await get()).resolved.effective.access).toBe("autoEdit");

  await update({ access: "ask" });
  now = await get();
  expect(now.personal.layer).toBeNull();
  repoAsks("full");
  expect((await get()).resolved.effective.access).toBe("ask");
});
