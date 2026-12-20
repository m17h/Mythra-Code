// @vitest-environment happy-dom
// Deliver on a `childResultsHeld` Inbox row must send the thread's revision: `child.deliverHeld`
// requires expectRev, so without it every press would be refused, and with a stale one a thread
// that moved on since the row was drawn is refused instead of delivered to blind.

import type { MythraClient } from "@mythra/client";
import { connectToFake, FakeEngine, makeThread, waitFor } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { useHeldActions } from "./data.ts";

const owner = makeThread({ id: "thr_OWNER", title: "Queue entries survive a restart", rev: 6 });

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;
let delivered: Promise<void>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  engine.put("thread", owner);
  let done = () => {};
  delivered = new Promise((resolve) => {
    done = resolve;
  });
  engine.handle("child.deliverHeld", () => {
    done();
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

function Deliver({ threadId }: { threadId: string }) {
  const held = useHeldActions();
  return (
    <button type="button" disabled={!held.ready(threadId)} onClick={() => held.deliver(threadId)}>
      Deliver
    </button>
  );
}

it("delivers held results at the thread's revision", async () => {
  client.subscribe("thread", { threadId: owner.id });
  await act(() => waitFor(client, (s) => s.entities.thread.has(owner.id)));
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <Deliver threadId={owner.id} />
      </EngineContext>,
    );
  });
  await act(() => waitFor(client, (s) => s.connection.phase === "ready"));
  const button = host.querySelector("button");
  expect(button?.disabled).toBe(false);
  await act(async () => button?.click());
  await act(() => delivered);

  const calls = engine.requests.filter((r) => r.method === "child.deliverHeld");
  expect(calls).toHaveLength(1);
  const params = calls[0]?.params as { cmd: { expectRev?: number }; args: unknown };
  expect(params.cmd.expectRev).toBe(6);
  expect(params.args).toEqual({ parentThreadId: owner.id });
});
