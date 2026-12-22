// @vitest-environment happy-dom
// Your sign-off is about the files you looked at. The bugs this guards: a double click that signs
// twice, a sign-off for the Receipt's files after they changed, one sent again on its own once the
// engine refused it, and a refusal nobody sees.
import type { MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  FakeRpcError,
  makeItem,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { DoneWhenHost } from "./DoneWhenHost.tsx";
import { DoneWhenUnder } from "./Lines.tsx";

const OLD = "a".repeat(40);
const NOW = "b".repeat(40);
const ids = { projectId: "prj_P1", taskId: "tsk_T1", threadId: "thr_1" };
const thread = makeThread({ id: ids.threadId, latestReceiptId: "rcp_1" });
const receipt = {
  id: "rcp_1",
  threadId: ids.threadId,
  taskId: ids.taskId,
  turnId: "trn_1",
  outcome: "completed",
  snapshotId: "snp_2",
  tree: OLD,
  baseSnapshotId: "snp_1",
  stats: { files: 0, insertions: 0, deletions: 0, binary: 0 },
  files: [],
  checkRunIds: [],
  risks: [],
  agentReport: null,
  durationMs: 1,
  provider: "claude",
  model: "claude-opus-5-5",
  createdAt: TEST_TIME,
  freshness: { state: "stale", reasons: ["treeChanged"] },
};
const criterion = {
  id: "crt_1",
  rev: 3,
  taskId: ids.taskId,
  kind: "statement",
  text: "Queued messages survive a restart",
  version: 1,
  sourceItemId: "itm_1",
  removed: false,
};

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine({ capabilities: ["criteria", "staleness"] });
  engine.put("project", {
    id: ids.projectId,
    rev: 1,
    name: "acme",
    path: "C:\\acme",
    hostId: engine.world.hostId,
    kind: "git",
    state: "ready",
    trusted: true,
    worktreeSetupCommand: null,
    createdAt: TEST_TIME,
  });
  engine.put("task", {
    id: ids.taskId,
    rev: 1,
    projectId: ids.projectId,
    title: "Keep the queue",
    state: "open",
    baseSnapshotId: "snp_1",
    request: { itemId: "itm_1", text: "Keep the queue" },
    createdAt: TEST_TIME,
  });
  engine.put("thread", thread);
  engine.put("item", makeItem({ id: "itm_1", threadId: ids.threadId, seq: 1, text: "Kept" }));
  engine.put("receipt", receipt);
  engine.put("criterion", criterion);
  engine.handle("checkout.liveTree", () => ({ tree: NOW }));
  client = connectToFake(engine).client;
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

it("signs off once, for the files as they are now, and says why it was refused", async () => {
  engine.handle("criteria.signOff", () => {
    throw new FakeRpcError("STALE_EVIDENCE", "the files are another tree now");
  });
  client.subscribe("thread", { threadId: thread.id });
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <DoneWhenHost threadId={thread.id} />
        <DoneWhenUnder threadId={thread.id} itemIds="itm_1" />
      </EngineContext>,
    );
  });
  await act(() => waitFor(client, (s) => s.entities.criterion.has(criterion.id)));
  const signOff = [...host.querySelectorAll("button")].find((b) => b.textContent === "Sign off");
  await act(async () => {
    signOff?.click();
    signOff?.click();
  });
  for (let i = 0; i < 200 && !host.querySelector('[role="alert"]'); i++) {
    await act(() => new Promise((r) => setTimeout(r, 5)));
  }

  expect(host.querySelector('[role="alert"]')?.textContent).toContain("The files changed while");
  const sent = engine.requests.filter((r) => r.method === "criteria.signOff");
  expect(sent.map((r) => r.params)).toEqual([
    {
      cmd: expect.objectContaining({ expectRev: 3 }),
      args: { criterionId: criterion.id, threadId: thread.id, tree: NOW },
    },
  ]);
});
