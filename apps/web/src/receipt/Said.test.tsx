// @vitest-environment happy-dom
// What was said in an attempt. The bugs these guard: an agent that filed no report leaves you without
// a word of what it said, or its last message reads like a report it never filed (or breaks the page:
// one with a picture in it needs the timeline, which the Receipt hasn't got); and an attempt that was
// told more than the others looks like it did as well on its own, or says you told it what an agent did.
import type { EntityOf, MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { AgentSays, type Instructions, Told } from "./Said.tsx";

const thread = makeThread({ id: "thr_1" });
/** An agent started this one: what that agent sends it is kept as if you had. */
const launched = makeThread({ id: "thr_2" });

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  engine.put("thread", thread);
  engine.put("thread", launched);
  engine.put("threadLaunch", {
    id: "lch_1",
    projectId: launched.projectId,
    launcherThreadId: "thr_9",
    launcherTurnId: "trn_9",
    threadId: launched.id,
    chain: 1,
    createdAt: TEST_TIME,
  });
  client = connectToFake(engine).client;
  await act(() => waitFor(client, (s) => s.connection.phase === "ready"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

const show = (ui: ReactNode) =>
  act(async () => root.render(<EngineContext value={client}>{ui}</EngineContext>));

it("quotes the agent's last message as its own words, and only when it filed no report", async () => {
  const text = "I couldn't run the tests here.\n\n```html\n<b>chart</b>\n```\n\nShall I try again?";
  const receipt = {
    id: "rcp_1",
    threadId: thread.id,
    provider: "codex",
    model: "gpt",
    agentReport: null,
    lastMessage: { text, truncated: false },
  } as unknown as EntityOf<"receipt">;
  await show(<AgentSays receipt={receipt} />);
  expect(host.textContent).toContain("didn't file a report, so this is its last message");
  const quote = host.querySelector("blockquote")?.textContent;
  expect(quote).toContain("I couldn't run the tests here.");
  expect(quote).toContain("<b>chart</b>");
  expect(quote).toContain("Shall I try again?");

  const agentReport = {
    summary: "Fixed it.",
    verified: [],
    notVerified: [],
    risks: [],
    followUps: [],
  };
  await show(<AgentSays receipt={{ ...receipt, agentReport } as EntityOf<"receipt">} />);
  expect(host.textContent).toContain("Fixed it.");
  expect(host.querySelector("blockquote")).toBeNull();
});

it("says what an attempt was told after its first message, and by you only when it was you", async () => {
  const told = (id: string, text: string) =>
    ({ itemId: id, at: TEST_TIME, text, truncated: false }) as Instructions[number];
  const one = [told("itm_2", "Keep the old date format.")];
  await show(<Told threadId={thread.id} all={one} />);
  const fold = host.querySelector("button");
  expect(fold?.textContent).toBe("Got 1 extra instruction from you");
  expect(host.textContent).not.toContain("Keep the old date format.");
  await act(async () => fold?.click());
  expect(host.querySelector("li")?.textContent).toContain("Keep the old date format.");

  client.subscribe("thread", { threadId: launched.id });
  await act(() => waitFor(client, (s) => s.entities.threadLaunch.size > 0));
  await show(<Told threadId={launched.id} all={[...one, told("itm_3", "Go on.")]} />);
  expect(fold?.textContent).toBe("Got 2 extra instructions");
});
