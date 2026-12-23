// @vitest-environment happy-dom
// The same permission buttons had other names in a thread ("Allow", "Allow for this session") than
// in the Inbox, and a provider's own label came doubled ("Deny · Deny and stop") or not at all: the
// Inbox said a plain "Deny" where the answer also stops the agent. One answer has one name on the
// thread's card, in the Inbox, in Ctrl+K and in its record.
import type { MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  makeItem,
  makeRequest,
  makeThread,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { Requests } from "../Requests.tsx";
import { RequestRecord } from "../timeline/Records.tsx";
import { type CardKeys, RequestBody } from "./RequestCard.tsx";

const threadId = "thr_A";
const opt = (kind: string, label: string) => ({ id: kind, kind, label });
/** The options as each adapter words them. */
const CLAUDE = [
  opt("allow", "Allow"),
  opt("allowSession", "Allow for this session"),
  opt("deny", "Deny"),
];
const CODEX = [
  opt("allow", "Allow once"),
  opt("other", 'Always allow "npm test" (saved to Codex\'s own rules)'),
  opt("deny", "Deny and stop"),
];

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;
let keys: CardKeys | null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  engine.put("thread", makeThread({ id: threadId }));
  client = connectToFake(engine).client;
  keys = null;
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

const names = (within: string) =>
  [...host.querySelectorAll(`${within} button`)].map((b) => b.textContent);

async function show(options: object[], prompt?: object) {
  const kind = (prompt as { kind?: string } | undefined)?.kind ?? "approval";
  const request = makeRequest({ id: "req_R", threadId, kind, options, ...(prompt && { prompt }) });
  engine.put("request", request);
  client.subscribe("thread", { threadId });
  await act(() => waitFor(client, (s) => s.entities.request.has(request.id)));
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <main>
          <Requests threadId={request.threadId} />
        </main>
        <aside>
          <RequestBody
            request={request}
            live
            bindKeys={(k) => {
              if (k) keys = k;
            }}
            seen={() => true}
            openThread={() => {}}
          />
        </aside>
      </EngineContext>,
    );
  });
}

it.each([
  ["Claude Code", CLAUDE, ["Allow once", "Allow for this thread", "Deny"]],
  ["Codex", CODEX, ["Allow once", "Deny and stop"]],
])("names %s's answers the same in the thread, the Inbox and Ctrl+K", async (_, options, want) => {
  await show(options);
  expect(names("main")).toEqual(want);
  expect(names("aside")).toEqual([...want, "Open thread"]);
  expect([keys?.allow?.label, keys?.deny?.label]).toEqual([want[0], want.at(-1)]);
});

// Codex and Cursor put the command in the title as well, so the thread's card said it twice.
it("shows a command once, in its well", async () => {
  const prompt = { kind: "approval", action: "command", title: "Run pnpm test?" };
  await show(CODEX, { ...prompt, command: "pnpm test" });
  const card = host.querySelector("main")?.textContent ?? "";
  expect(card).toContain("wants to run a command");
  expect(card.split("pnpm test")).toHaveLength(2);
});

// What the Run button starts is asked every time: the thread's grant would let it change unseen.
it("offers an agent's Run for the thread, and a change to its commands only once", async () => {
  await show([], { kind: "runControl", action: "start", name: "App", command: "pnpm dev" });
  expect(names("main")).toEqual(["Deny", "Approve", "Allow for this thread"]);
  await act(async () => root.unmount());
  root = createRoot(host);
  const save = [{ name: "App", run: "pnpm start", beforeEachRun: null }];
  await show([], { kind: "runControl", action: "save", save, remove: ["Old"] });
  expect(names("main")).toEqual(["Deny", "Approve"]);
  for (const card of ["main", "aside"]) {
    expect(host.querySelector(card)?.textContent).toContain("pnpm start");
    expect(host.querySelector(card)?.textContent).toContain("Remove Old");
  }
});

it("records an answer under the name it was given by", async () => {
  await show(CLAUDE);
  const item = makeItem({ id: "itm_R", threadId, seq: 1, type: "request", requestId: "req_R" });
  const answer = { kind: "approval", optionId: "allowSession" };
  await act(async () => {
    engine.put(
      "request",
      makeRequest({
        ...{ id: "req_R", threadId, rev: 2, options: CLAUDE, state: "answered" },
        claim: { by: "local", at: "2026-12-21T10:00:00.000Z", answer },
      }),
    );
    if (item.type !== "request") return;
    root.render(
      <EngineContext value={client}>
        <RequestRecord item={item} />
      </EngineContext>,
    );
  });
  expect(host.textContent).toContain("Allowed for this thread: pnpm test");
});
