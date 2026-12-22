// @vitest-environment happy-dom
// Reviewing an attempt: a finding on lines of its diff, and Request changes. The bugs these guard: a
// finding pinned to other lines or another Receipt than the ones on screen, or added twice; what you
// wrote lost to a refusal, or to a run that ends while you write; and a message sent to the agent
// that isn't the one on screen, or twice.
import type { EntityOf, MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  FakeRpcError,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { Changes } from "./Changes.tsx";
import { RequestChanges } from "./RequestChanges.tsx";

const thread = makeThread({ id: "thr_1", rev: 5, latestReceiptId: "rcp_1" });
const receipt = (n: number) =>
  ({
    id: `rcp_${n}`,
    threadId: thread.id,
    taskId: thread.taskId,
    snapshotId: `snp_${n}`,
    baseSnapshotId: "snp_0",
    stats: { files: 1, insertions: 2, deletions: 1, binary: 0 },
    files: [{ path: "a.js", status: "modified", insertions: 2, deletions: 1, binary: false }],
    createdAt: TEST_TIME,
  }) as unknown as EntityOf<"receipt">;
const line = (t: string, s: string) => ({ t, s });
const hunk = {
  oldStart: 4,
  oldLines: 2,
  newStart: 4,
  newLines: 3,
  lines: [line(" ", "a"), line("-", "b"), line("+", "B"), line("+", "C")],
};

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine({ capabilities: ["findings"] });
  engine.put("thread", thread);
  engine.handle("diff.file", () => ({
    path: "a.js",
    binary: false,
    truncated: false,
    hunks: [hunk],
  }));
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
const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find((b) => b.textContent?.startsWith(text));
const area = () => document.body.querySelector("textarea");
const sent = (method: string) => engine.requests.filter((r) => r.method === method);

async function until(pred: () => unknown) {
  while (!pred()) await act(() => new Promise((r) => setTimeout(r, 5)));
}
async function type(text: string) {
  await act(async () => {
    const el = area() as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const press = (el: Element | null | undefined, key: string, shiftKey = false) =>
  act(async () => {
    el?.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
  });

it("adds a finding once, on the lines picked, and keeps it through a refusal and a new Receipt", async () => {
  let refuse = true;
  engine.handle("findings.add", () => {
    if (refuse) throw new FakeRpcError("INTERNAL", "Git didn't answer.");
    return { findingId: "fnd_1" };
  });
  const page = (n: number) => (
    <Changes own={{ thread, receipt: receipt(n) }} others={[]} canAdd show={null} />
  );
  await show(page(1));
  await until(() => host.querySelector("[data-row]"));

  // From the first line it added, down to the next, by keyboard.
  const at = (row: number) => host.querySelector<HTMLElement>(`[data-row="${row}"]`);
  await press(at(2), "ArrowDown", true);
  await act(async () => at(3)?.click());
  await type("Round once, at the end.");
  await act(async () => button("Add finding")?.click());
  await until(() => host.querySelector("[role=alert]"));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Git didn't answer.");

  // A run ends while it's still there: it stays about the lines that were picked.
  await show(page(2));
  expect(area()?.value).toBe("Round once, at the end.");
  refuse = false;
  await act(async () => {
    button("Add finding")?.click();
    button("Add finding")?.click();
  });
  await until(() => !area());
  expect(sent("findings.add").map((r) => (r.params as { args: object }).args)).toEqual(
    [1, 2].map(() => ({
      threadId: thread.id,
      receiptId: "rcp_1",
      path: "a.js",
      side: "new",
      startLine: 5,
      endLine: 6,
      severity: "shouldFix",
      body: "Round once, at the end.",
    })),
  );
  // Then the diff is the new Receipt's.
  await until(() => sent("diff.file").length === 2);
  expect(sent("diff.file")[1]?.params).toMatchObject({ scope: { to: "snp_2" } });
});

it("sends the message on screen, as edited, once", async () => {
  const refs = [{ kind: "finding", findingId: "fnd_1" }];
  engine.handle("attempt.changesPreview", () => ({
    threadId: thread.id,
    text: "1. Blocker: `a.js`, line 5",
    refs,
    findings: 1,
    criteria: 0,
  }));
  engine.handle("attempt.requestChanges", () => ({ turnId: "trn_9" }));
  const done = vi.fn();
  await show(<RequestChanges thread={thread} done={done} />);
  await act(async () => button("Request changes")?.click());
  await until(area);
  expect(area()?.value).toBe("1. Blocker: `a.js`, line 5");
  expect(sent("attempt.requestChanges")).toEqual([]);

  await type("Only this: round once.");
  await act(async () => {
    button("Send")?.click();
    button("Send")?.click();
  });
  await until(() => done.mock.calls.length > 0);
  expect(sent("attempt.requestChanges").map((r) => r.params)).toEqual([
    {
      cmd: expect.objectContaining({ expectRev: 5 }),
      args: { threadId: thread.id, text: "Only this: round once.", refs },
    },
  ]);
  expect(done).toHaveBeenCalledExactlyOnceWith("Sent to attempt A");
});
