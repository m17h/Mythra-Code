// @vitest-environment happy-dom
// Picking another provider's model in a started thread changed it on the spot, and the next message
// then went to an agent that had never seen the conversation, with nothing said. The user has to
// choose first, nothing may change until they do, and Hand off has to open on the model they
// picked. Changing models where nothing is left behind stays one press.
import type { MythraClient } from "@mythra/client";
import { FAKE_CAPABILITIES, FakeEngine, makeThread, waitFor } from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { HandoffHost } from "../handoff/HandoffHost.tsx";
import { closeHandoff } from "../handoff/open.ts";
import { Composer } from "./Composer.tsx";

const provider = (id: string, displayName: string) => ({
  id,
  displayName,
  status: "ready",
  minVersion: "1.0.0",
  auth: { billing: "subscription", label: `${displayName} plan`, fingerprint: `fp-${id}` },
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
const model = (id: string, on: string, isDefault = false) => ({
  ...{ id, provider: on, label: id },
  ...(isDefault ? { default: true } : {}),
});
const MODELS: Record<string, object[]> = {
  claude: [model("opus", "claude", true), model("sonnet", "claude")],
  codex: [model("gpt-big", "codex", true), model("gpt-mini", "codex")],
};

const id = "thr_A";
const binding = { ...makeThread({ id }).binding, model: "opus", permissionMode: "claude-edit" };
const session = { sessionId: "session-1", runtimeGeneration: 1, provider: "claude" };
/** Its agent has the conversation. */
const started = makeThread({ id, binding, providerSession: session });

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine({ capabilities: [...FAKE_CAPABILITIES, "handoff"] });
  engine.put("provider", provider("claude", "Claude Code"));
  engine.put("provider", provider("codex", "Codex"));
  engine.handle("providers.models", (args) => ({ models: MODELS[String(args.provider)] ?? [] }));
  engine.handle("thread.update", (args, ctx) => {
    const now = engine.world.get("thread", id) as { binding: object };
    ctx.update("thread", id, { binding: { ...now.binding, ...(args.binding as object) } });
    return {};
  });
  engine.handle("handoff.preview", () => ({
    previewId: "pv1",
    sourceThreadId: id,
    sourceTree: "a".repeat(40),
    briefing: "What was asked, and what was done.",
    briefingDigest: "b".repeat(64),
    sections: [{ id: "request", title: "Request", included: true }],
    target: { provider: "codex", model: "gpt-mini", billing: "subscription", authLabel: "Plan" },
    context: null,
    sourceBusy: false,
    sameCheckoutAllowed: true,
    newWorktreeAllowed: true,
  }));
});

afterEach(async () => {
  await act(async () => {
    closeHandoff();
    root.unmount();
  });
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(thread: ReturnType<typeof makeThread>) {
  engine.put("thread", thread);
  client = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
  const history = createMemoryHistory({ initialEntries: ["/"] });
  const router = createRouter({ routeTree: createRootRoute(), history });
  await act(async () => {
    root.render(
      <RouterContextProvider router={router}>
        <EngineContext value={client}>
          <Composer threadId={thread.id} />
          <HandoffHost threadId={id} />
        </EngineContext>
      </RouterContextProvider>,
    );
  });
  await act(() => waitFor(client, (s) => s.topics.get(`thread:${id}`)?.phase === "live"));
}

/** Runs what is on its way (a reply, a render) until `look` finds something. */
async function until<T>(look: () => T | undefined | null | false): Promise<T> {
  for (;;) {
    const found = look();
    if (found) return found;
    await act(() => new Promise((r) => setTimeout(r, 1)));
  }
}

const withText = (selector: string, text: string) =>
  [...document.body.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent === text);
const dialog = () =>
  document.body.querySelector<HTMLElement>('[data-state="open"] [role="dialog"]');
const press = async (text: string) => {
  const el = await until(() => withText("button", text));
  await act(async () => el.click());
};
const sent = (method: string) =>
  engine.requests
    .filter((r) => r.method === method)
    .map((r) => (r.params.args ?? r.params) as Record<string, unknown>);

async function pick(name: string) {
  const chip = await until(() => host.querySelector<HTMLElement>('[aria-label^="Model: "]'));
  await act(async () => chip.click());
  // Found by searching, whatever provider the picker opened on; Enter picks the first match.
  const search = await until(() => host.querySelector<HTMLInputElement>("[data-mp-search]"));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, name);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await until(() => host.querySelector("[data-next]"));
  await act(async () => {
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

/** The question picking led to; a thread that changed instead of asking fails here at once. */
async function question(): Promise<HTMLElement> {
  await until(() => dialog() ?? sent("thread.update")[0]);
  expect(sent("thread.update")).toEqual([]);
  return dialog() as HTMLElement;
}

it("asks before another provider takes over, and starts fresh only when told", async () => {
  await mount(started);
  await pick("gpt-mini");
  expect((await question()).textContent).toContain(
    "This conversation is with Claude Code, and Codex can't read it.",
  );
  expect(document.activeElement?.textContent).toBe("Cancel");
  await press("Cancel");
  await until(() => !dialog());
  expect(sent("thread.update")).toEqual([]);

  await pick("gpt-mini");
  await question();
  await press("Start fresh on Codex");
  await until(() => !dialog());
  expect(sent("thread.update")).toEqual([
    {
      threadId: id,
      binding: { provider: "codex", model: "gpt-mini", permissionMode: "codex-edit" },
    },
  ]);
  // Until that message goes, the composer says what it will do; and going back asks nothing.
  await until(() => host.textContent?.includes("Codex starts fresh with your next message"));
  await pick("opus");
  await until(() => sent("thread.update").length === 2);
  expect(dialog()).toBeNull();
  await until(() => !host.textContent?.includes("starts fresh"));
});

it("hands off to the model that was picked, and leaves the thread as it is", async () => {
  await mount(started);
  await pick("gpt-mini");
  await question();
  await press("Hand off…");
  await until(() => withText("h2", "Hand off"));
  const preview = await until(() => sent("handoff.preview")[0]);
  expect(preview).toMatchObject({
    sourceThreadId: id,
    target: { provider: "codex", model: "gpt-mini", permissionMode: "codex-edit" },
  });
  expect(sent("thread.update")).toEqual([]);
});

it("asks nothing when no conversation is left behind", async () => {
  await mount(started);
  await pick("sonnet");
  await until(() => sent("thread.update").length === 1);
  expect(dialog()).toBeNull();
  // Nothing has been said yet: there's nothing to lose.
  await act(async () => engine.put("thread", { ...makeThread({ id, binding }), rev: 9 }));
  await pick("gpt-big");
  await until(() => sent("thread.update").length === 2);
  expect(dialog()).toBeNull();
});

it("offers a sub-agent's thread only a fresh start: it can't be handed off", async () => {
  const lineage = { kind: "child", parentThreadId: "thr_P", childTaskId: "dlg_C1" };
  await mount(makeThread({ id, binding, providerSession: session, lineage }));
  await pick("gpt-big");
  expect([...(await question()).querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Cancel",
    "Start fresh on Codex",
  ]);
});
