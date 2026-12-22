// @vitest-environment happy-dom
// Second opinions on the Receipt (M4.7). The bugs this guards: a review on an API key nobody was told
// about, a double click that pays twice, the keyboard's place lost with the button that started it, one
// started on a plan with nothing left, and an answer that couldn't be read going missing.
import type { MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { SecondOpinion } from "./SecondOpinion.tsx";

const thread = makeThread({ id: "thr_1", latestReceiptId: "rcp_1" });
const receipt = {
  id: "rcp_1",
  threadId: thread.id,
  taskId: thread.taskId,
  tree: "a".repeat(40),
  stats: { files: 1, insertions: 1, deletions: 0, binary: 0 },
  provider: "claude",
} as never;
const provider = (id: string, billing: string) => ({
  id,
  status: "ready",
  minVersion: "1.0.0",
  auth: { billing, label: `${id} sign-in`, fingerprint: id },
  isolated: false,
  capabilities: {
    steer: true,
    interrupt: true,
    resume: true,
    approvals: true,
    questions: true,
    images: true,
    permissionModes: [{ id: "look", label: "Read-only", level: "readOnly" }],
    efforts: null,
    mythraTools: true,
    nativeSubagents: true,
    skills: "native",
  },
});
const run = {
  id: "rvw_1",
  taskId: thread.taskId,
  attemptThreadId: thread.id,
  receiptId: "rcp_1",
  tree: "a".repeat(40),
  provider: "codex",
  model: "gpt-6.3",
  effort: null,
  billing: "apiKey",
  status: "done",
  refused: 0,
  startedAt: TEST_TIME,
  endedAt: TEST_TIME,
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
  engine = new FakeEngine({ capabilities: ["secondOpinion"] });
  engine.put("thread", thread);
  engine.put("task", {
    id: thread.taskId,
    rev: 1,
    projectId: thread.projectId,
    title: "Fix it",
    state: "open",
    baseSnapshotId: "snp_1",
    request: { itemId: "itm_1", text: "Fix it" },
    createdAt: TEST_TIME,
  });
  engine.put("provider", provider("claude", "subscription"));
  engine.handle("providers.models", ({ provider: p }) => ({
    models: [{ id: "gpt-6.3", provider: p, label: "GPT-6.3", default: true }],
  }));
  engine.handle("review.start", () => {
    engine.put("reviewRun", { ...run, status: "running", endedAt: undefined });
    return { reviewRunId: "rvw_1" };
  });
  client = connectToFake(engine).client;
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

async function until(pred: () => boolean) {
  for (let i = 0; i < 200 && !pred(); i++) {
    await act(() => new Promise((r) => setTimeout(r, 5)));
  }
  expect(pred()).toBe(true);
}

async function open() {
  client.subscribe("providers");
  client.subscribe("task", { taskId: thread.taskId });
  await act(() => waitFor(client, (s) => s.entities.provider.size === 2));
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <SecondOpinion thread={thread} receipt={receipt} />
      </EngineContext>,
    );
  });
  await act(async () => {
    button("Ask for one")?.focus();
    button("Ask for one")?.click();
  });
  await until(() => text().includes("Who pays"));
}

it("says that an API key pays, and starts one review however often you press", async () => {
  engine.put("provider", provider("codex", "apiKey"));
  await open();
  expect(text()).toContain("An API key pays for this review");
  await act(async () => {
    button("Start review")?.click();
    button("Start review")?.click();
  });
  const starts = engine.requests.filter((r) => r.method === "review.start");
  expect(starts.map((r) => r.params.args)).toEqual([
    {
      threadId: "thr_1",
      receiptId: "rcp_1",
      provider: "codex",
      model: "gpt-6.3",
      effort: null,
      account: "main",
      billing: "apiKey",
    },
  ]);
  const at = () => document.activeElement?.getAttribute("aria-label");
  await until(() => at() === "Second opinion from GPT-6.3");
});

it("doesn't start on a plan that's at its limit", async () => {
  engine.put("provider", provider("codex", "subscription"));
  engine.put("providerLimit", {
    provider: "codex",
    window: "weekly",
    usedPercent: 100,
    resetsAt: "2999-01-01T00:00:00.000Z",
    source: "provider",
  });
  await open();
  await until(() => text().includes("This plan is at its limit"));
  expect(button("Start review")?.disabled).toBe(true);
});

it("lists what it found, worst first, and what it couldn't read as it was written", async () => {
  const finding = (id: string, more: object) => ({
    id,
    taskId: thread.taskId,
    attemptThreadId: thread.id,
    path: "src/a.ts",
    startLine: 3,
    endLine: 4,
    side: "new",
    severity: "note",
    body: id,
    source: "review",
    reviewRunId: run.id,
    createdAt: TEST_TIME,
    ...more,
  });
  const raw = '{"path": "src/a.ts",\n  "sever';
  engine.put("provider", provider("codex", "apiKey"));
  engine.put("reviewRun", { ...run, rawFindingId: "fnd_raw" });
  engine.put("finding", finding("fnd_raw", { path: "", startLine: 0, endLine: 0, body: raw }));
  engine.put("finding", finding("fnd_1", { severity: "note" }));
  engine.put("finding", finding("fnd_2", { severity: "blocker" }));
  client.subscribe("task", { taskId: thread.taskId });
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <SecondOpinion thread={thread} receipt={receipt} />
      </EngineContext>,
    );
  });
  await until(() => text().includes("1 blocker · 1 note"));
  const rows = [...document.body.querySelectorAll("[data-severity]")].map((r) => r.textContent);
  expect(rows).toEqual([
    expect.stringMatching(/^Blockersrc\/a\.ts:3–4fnd_2$/),
    expect.stringMatching(/^Notesrc\/a\.ts:3–4fnd_1$/),
    expect.stringContaining(raw),
  ]);
});
