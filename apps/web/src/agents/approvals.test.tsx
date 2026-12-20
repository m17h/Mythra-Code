// @vitest-environment happy-dom
import type { MythraClient } from "@mythra/client";
import { FakeEngine, makeItem, makeRequest, makeThread } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { Thread } from "../Thread.tsx";
import { RequestRecord } from "../timeline/Records.tsx";

// decisions/0006: a sub-agent's request goes to its parent agent. The user sees that it asked, and
// never gets an Allow or Deny for it: not below the sub-agent's timeline, not in its record.
const parent = makeThread({ id: "thr_PARENT" });
const child = makeThread({
  id: "thr_CHILD",
  title: "Fix the flaky test",
  lineage: { kind: "child", parentThreadId: parent.id, childTaskId: "dlg_1" },
});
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
  engine.put("thread", parent);
  engine.put("thread", child);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

it("never offers the user an answer to a request routed to the parent agent", async () => {
  engine.put(
    "request",
    makeRequest({
      id: "req_ROUTED",
      threadId: child.id,
      routedTo: { kind: "parentAgent", parentThreadId: parent.id },
    }),
  );
  const item = makeItem({
    id: "itm_R",
    threadId: child.id,
    seq: 1,
    type: "request",
    requestId: "req_ROUTED",
  });
  engine.put("item", item);
  client = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <Thread threadId={child.id} projectId={child.projectId} />
        {/* The timeline is virtualized and draws no rows without layout, so mount the row itself */}
        {item.type === "request" && <RequestRecord item={item} />}
      </EngineContext>,
    );
  });
  expect(client.store.getSnapshot().topics.get(`thread:${child.id}`)?.phase).toBe("live");
  expect(host.textContent).toContain("to run pnpm test");
  const labels = [...host.querySelectorAll("button")].map((b) => b.textContent ?? "");
  expect(labels.filter((l) => /allow|deny/i.test(l))).toEqual([]);
  expect(host.querySelector("fieldset")).toBeNull();
});
