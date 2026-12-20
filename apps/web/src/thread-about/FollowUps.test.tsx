// @vitest-environment happy-dom
// Cancel on a follow-up must send the follow-up's revision. `followUp.cancel` takes an optional
// expectRev, and the client only sends an explicit one, so without it a follow-up that fired after
// the sheet was drawn would be cancelled blind instead of refused.

import type { MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import type { ProjectId } from "@mythra/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { FollowUps } from "./FollowUps.tsx";

const owner = makeThread({ id: "thr_OWNER", title: "Queue entries survive a restart" });
const watched = makeThread({ id: "thr_WATCHED", title: "Update the queue docs", taskId: "tsk_T2" });
const followUp = {
  id: "fup_F1",
  rev: 4,
  projectId: "prj_P1",
  ownerThreadId: owner.id,
  ownerTurnId: "trn_T1",
  threadId: watched.id,
  when: "finished",
  afterTurnSeq: 1,
  status: "waiting",
  delivery: "none",
  createdAt: TEST_TIME,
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
  engine = new FakeEngine();
  engine.put("thread", owner);
  engine.put("thread", watched);
  engine.put("followUp", followUp);
  engine.handle("threads.list", () => ({ threads: [owner, watched] }));
  engine.handle("followUp.cancel", (_args, ctx) => {
    ctx.update("followUp", followUp.id, { status: "cancelled", cancelledBy: "user" });
    return {};
  });
  client = connectToFake(engine).client;
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

it("cancels a follow-up at the revision it showed", async () => {
  client.subscribe("thread", { threadId: owner.id });
  await act(() => waitFor(client, (s) => s.entities.followUp.has(followUp.id)));
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <FollowUps threadId={owner.id} projectId={"prj_P1" as ProjectId} openThread={() => {}} />
      </EngineContext>,
    );
  });
  await act(() => waitFor(client, (s) => s.connection.phase === "ready"));
  const cancel = host.querySelector<HTMLButtonElement>('[aria-label^="Cancel the follow-up"]');
  expect(cancel).not.toBeNull();
  await act(async () => cancel?.click());
  await act(() =>
    waitFor(client, (s) => s.entities.followUp.get(followUp.id)?.status === "cancelled"),
  );

  const calls = engine.requests.filter((r) => r.method === "followUp.cancel");
  expect(calls).toHaveLength(1);
  const params = calls[0]?.params as { cmd: { expectRev?: number }; args: unknown };
  expect(params.cmd.expectRev).toBe(4);
  expect(params.args).toEqual({ followUpId: followUp.id });
  // Cancelled: nothing left to cancel.
  expect(host.querySelector('[aria-label^="Cancel the follow-up"]')).toBeNull();
});
