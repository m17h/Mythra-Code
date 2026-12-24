// A cloned repository can't give its agents Full access (decisions/0018): what its file asks for is
// reported, not applied, and the user's choice in Mythra is kept outside the repository.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResultOf, SnapshotOf, ThreadId } from "@mythra/protocol";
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

it("gives agents the limits Settings shows: the user's own, never more than that from the repo", async () => {
  h = await FeatureHarness.start();
  const projectId = await h.project();
  const { threadId } = await h.thread(projectId);
  const agent = {
    threadId: threadId as ThreadId,
    provider: "codex",
    generation: 1,
    depth: 0,
    maxDepth: 1,
    ceiling: "ask",
  } as Parameters<typeof h.engine.agent.targets>[0];
  const applied = async () => {
    const { limits } = await h.engine.agent.targets(agent, {});
    const followUps = await h.engine.agent.followUpList(agent, { status: "open" });
    return [
      limits.maxDepth,
      limits.maxActiveChildren,
      limits.maxOnMachine,
      limits.maxLaunchesPerRun,
      followUps.limits.maxOpen,
      followUps.limits.agentsMayLaunch,
    ];
  };
  const setPersonal = async (layer: object) => {
    const { personal } = await h.query<ResultOf<"projectConfig.get">>("projectConfig.get", {
      projectId,
    });
    await h.ok("projectConfig.setPersonal", { projectId, layer, expectedRev: personal.rev });
  };

  mkdirSync(join(h.projectDir, ".mythra"), { recursive: true });
  const repo = {
    subagents: { maxActiveChildren: 16, maxLaunchesPerRun: 5 },
    followUps: { maxPending: 50 },
  };
  writeFileSync(join(h.projectDir, ".mythra", "project.json"), JSON.stringify(repo));
  expect(await applied()).toEqual([1, 6, 12, 5, 10, true]);

  await setPersonal({
    subagents: { maxActiveChildren: 2 },
    followUps: { maxPending: 1, agentsMayLaunch: false },
  });
  expect(await applied()).toEqual([1, 2, 12, 5, 1, false]);

  // Settings' own limits hold everywhere (decisions/0022): the smaller one counts.
  await setPersonal({ subagents: { maxDepth: 0, maxActiveChildren: 8 } });
  expect(await applied()).toEqual([0, 6, 12, 5, 10, true]);
  const { settings } = (await h.engine.snapshot("settings", {})).snapshot as SnapshotOf<"settings">;
  const patch = { subagentsAtOnce: { perThread: 30, machine: null } };
  await h.ok("settings.update", { patch }, { expectRev: settings.rev });
  expect(await applied()).toEqual([0, 8, null, 5, 10, true]);
});
