// @vitest-environment happy-dom
// A stale hand-off is refused and never silently continued: when the source ran (or its files
// changed) after the briefing was written, `handoff.start` answers STALE_SOURCE. The dialog must
// say why, open nothing, and send nothing more until Morgan rebuilds the briefing.
import type { MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  FakeRpcError,
  makeThread,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { until } from "../testing/until.ts";
import { HandoffDialog } from "./HandoffDialog.tsx";

const caps = (id: string) => ({
  id,
  status: "ready",
  minVersion: "1.0.0",
  auth: { billing: "subscription", label: `${id} plan`, fingerprint: `fp-${id}` },
  isolated: false,
  capabilities: {
    steer: true,
    interrupt: true,
    resume: true,
    approvals: true,
    questions: true,
    images: true,
    permissionModes: [
      { id: `${id}-ask`, label: "Ask", level: "ask" },
      { id: `${id}-edit`, label: "Edit", level: "autoEdit" },
    ],
    efforts: ["low", "high"],
    mythraTools: true,
    nativeSubagents: true,
    skills: "native",
  },
});
const source = makeThread({ id: "thr_SRC", title: "Fix the upload test" });
const preview = (n: number) => ({
  previewId: `pv${n}`,
  sourceThreadId: source.id,
  sourceTree: "a".repeat(40),
  briefing: `Briefing ${n}: the request, the runs, the files.`,
  briefingDigest: "b".repeat(64),
  sections: [{ id: "request", title: "Request", included: true }],
  target: { provider: "codex", model: "gpt-6.3", billing: "subscription", authLabel: "codex plan" },
  context: null,
  sourceBusy: false,
  sameCheckoutAllowed: true,
  newWorktreeAllowed: true,
});

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;
let previews = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  engine.put("provider", caps("claude"));
  engine.put("provider", caps("codex"));
  engine.put("thread", source);
  previews = 0;
  engine.handle("providers.models", ({ provider }) => ({
    models:
      provider === "codex"
        ? [{ id: "gpt-6.3", provider: "codex", label: "gpt-6.3", default: true }]
        : [{ id: "claude-opus-5-5", provider: "claude", label: "Opus 5.5", default: true }],
  }));
  engine.handle("handoff.preview", () => preview(++previews));
  engine.handle("handoff.start", () => {
    throw new FakeRpcError("STALE_SOURCE", "source changed", { reason: "ran" });
  });
  client = connectToFake(engine).client;
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(text),
  );

it("refuses a stale source with its reason and sends nothing more", async () => {
  const started = vi.fn();
  // The thread is on screen (subscribed) whenever its Hand off is open.
  client.subscribe("providers");
  client.subscribe("thread", { threadId: source.id });
  await act(() =>
    waitFor(client, (s) => s.entities.provider.size === 2 && s.entities.thread.has(source.id)),
  );
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <HandoffDialog thread={source} open onClose={() => {}} onStarted={started} />
      </EngineContext>,
    );
  });
  // The briefing arrives, on the other provider by default.
  await until(
    () => document.body.querySelector("textarea")?.value.startsWith("Briefing 1") ?? false,
  );
  const go = button("Continue on gpt-6.3");
  expect(go?.disabled).toBe(false);
  const textarea = document.body.querySelector("textarea");
  if (!textarea) throw new Error("no briefing field");

  await act(async () => go?.click());
  await until(
    () => document.body.textContent?.includes("Not handed off: the thread changed") ?? false,
  );

  expect(document.body.textContent).toContain("it ran again after this briefing was written");
  expect(started).not.toHaveBeenCalled();
  expect(button("Continue on gpt-6.3")?.disabled).toBe(true);
  // A second press sends nothing: the refusal stands until the briefing is rebuilt.
  await act(async () => button("Continue on gpt-6.3")?.click());
  const starts = engine.requests.filter((r) => r.method === "handoff.start");
  expect(starts).toHaveLength(1);
  expect(
    (starts[0]?.params as { args?: { previewId?: string } } | undefined)?.args?.previewId,
  ).toBe("pv1");

  // Rebuilding writes a fresh briefing and lets Morgan decide again.
  await act(async () => button("Rebuild briefing")?.click());
  await until(
    () => document.body.querySelector("textarea")?.value.startsWith("Briefing 2") ?? false,
  );
  expect(button("Continue on gpt-6.3")?.disabled).toBe(false);
  expect(engine.requests.filter((r) => r.method === "handoff.start")).toHaveLength(1);
});

it("stays on the thread's account on the same provider, and takes none along to another", async () => {
  const thread = { ...source, binding: { ...source.binding, account: "work" as never } };
  client.subscribe("providers");
  await act(() => waitFor(client, (s) => s.entities.provider.size === 2));
  const sent = () =>
    engine.requests
      .filter((r) => r.method === "handoff.preview")
      .map((r) => (r.params as { target: { provider: string; account?: string } }).target);
  for (const provider of [source.binding.provider, "codex"]) {
    await act(async () => {
      root.render(
        <EngineContext value={client}>
          <HandoffDialog
            key={provider}
            thread={thread}
            first={{ provider: provider as never }}
            open
            onClose={() => {}}
            onStarted={() => {}}
          />
        </EngineContext>,
      );
    });
    await until(() => sent().some((t) => t.provider === provider));
  }
  expect(sent().map((t) => [t.provider, t.account])).toEqual([
    ["claude", "work"],
    ["codex", undefined],
  ]);
});
