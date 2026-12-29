// @vitest-environment happy-dom
// Settings' real risks: a dictation key showing up on screen once saved (or in an error), the
// sub-agent guidance losing what the user typed: on a failed save, past the 2,000-character limit,
// or when the engine's copy changes while they're still typing; a provider shown by its raw id;
// a provider switched to API-key billing before its key is saved; and spending limits, moved here
// from the Usage page (M3.36): shown only while a provider is billed to a key, and a limit set
// before the move still shows and changes without losing the others.
import type { MythraClient } from "@mythra/client";
import { FakeEngine, FakeRpcError, makeSettings, waitFor } from "@mythra/client/test-support";
import { UsageReport } from "@mythra/protocol/usage-report";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { General } from "./General.tsx";
import { GUIDANCE_MAX, guidanceReducer, initialGuidance } from "./guidance.ts";
import { Privacy, RECEIVED, UsageCountsSetup } from "./Privacy.tsx";
import { Providers } from "./Providers.tsx";
import { Subagents } from "./Subagents.tsx";
import { VoiceKey } from "./VoiceKey.tsx";

const KEY = "sk-test-0123456789abcdef";

let engine: FakeEngine;
let client: MythraClient | undefined;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  engine.put("settings", makeSettings());
  engine.handle("providers.models", () => ({ models: [] }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  client?.close();
  client = undefined;
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(node: React.ReactNode) {
  const c = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
  client = c;
  await act(async () => root.render(<EngineContext value={c}>{node}</EngineContext>));
  await act(() => waitFor(c, (s) => s.connection.phase === "ready"));
  return c;
}

const calls = (method: string) => engine.requests.filter((r) => r.method === method);
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));

function setValue(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const proto = el instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function button(label: string) {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`No "${label}" button`);
  return b;
}

/** Opens a provider's row, or the limits' or the dictation key's, by its name. */
async function unfold(name: string) {
  const b = [...host.querySelectorAll<HTMLElement>("button[aria-expanded=false]")].find((x) =>
    x.textContent?.startsWith(name),
  );
  if (!b) throw new Error(`No closed "${name}" row`);
  await act(async () => b.click());
}

/** Everything a person or a screen reader could get from the page, attributes included. */
const everything = () =>
  host.innerHTML +
  [...host.querySelectorAll("input, textarea")]
    .map((el) => (el as HTMLInputElement).value)
    .join("|");

it("never shows the dictation key once saved, nor in a refusal", async () => {
  let configured = false;
  engine.handle("voice.status", () =>
    configured ? { configured, provider: "openai" } : { configured },
  );
  let refuse = true;
  engine.handle("voice.setKey", (args) => {
    if (refuse)
      throw new FakeRpcError("INVALID_PARAMS", `the keychain refused ${String(args.key)}`);
    configured = true;
    return {};
  });
  await mount(<VoiceKey />);
  await settle();
  await unfold("Dictation key");

  const field = () => host.querySelector<HTMLInputElement>('input[type="password"]');
  await act(async () => setValue(field() as HTMLInputElement, KEY));
  await act(async () => button("Save key").click());
  await settle();
  // Refused: the reason shows, the key doesn't.
  expect(host.textContent).toContain("Not saved");
  expect(host.innerHTML).not.toContain(KEY);

  refuse = false;
  await act(async () => button("Save key").click());
  await settle();
  expect(calls("voice.setKey").at(-1)?.params.args).toMatchObject({ provider: "openai", key: KEY });
  expect(host.textContent).toContain("Saved · OpenAI");
  expect(field()).toBeNull();
  expect(everything()).not.toContain(KEY);
  expect(everything()).not.toContain(KEY.slice(-4));
});

it("keeps the guidance on a failed save, says why, and sends it again only when asked", async () => {
  let fail = true;
  engine.handle("settings.update", (args, ctx) => {
    if (fail) throw new FakeRpcError("INVALID_STATE", "The settings file is read-only.");
    ctx.update("settings", "_", args.patch as Record<string, unknown>);
    return {};
  });
  const c = await mount(<Subagents />);
  await act(() => waitFor(c, (s) => s.topics.get("settings")?.phase === "live"));
  const area = () => host.querySelector("textarea") as HTMLTextAreaElement;

  await act(async () => setValue(area(), "Use GPT for code review."));
  await act(async () => area().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await settle();
  expect(calls("settings.update")).toHaveLength(1);
  expect(area().value).toBe("Use GPT for code review.");
  expect(host.textContent).toContain("The settings file is read-only.");

  // No retry on its own: blurring again, or waiting past the typing pause, sends nothing.
  await act(async () => area().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await act(() => new Promise((r) => setTimeout(r, 900)));
  expect(calls("settings.update")).toHaveLength(1);

  fail = false;
  await act(async () => button("Try again").click());
  await settle();
  const sent = calls("settings.update");
  expect(sent).toHaveLength(2);
  expect(sent[1]?.params.args).toEqual({ patch: { subagentGuidance: "Use GPT for code review." } });
  expect((sent[1]?.params.cmd as { expectRev?: number } | undefined)?.expectRev).toBe(1);
  expect(host.textContent).not.toContain("Not saved");
  expect(area().value).toBe("Use GPT for code review.");
});

it("saves any whole number of sub-agents at once, or no limit, and nothing else", async () => {
  engine.handle("settings.update", (args, ctx) => {
    ctx.update("settings", "_", args.patch as Record<string, unknown>);
    return {};
  });
  const c = await mount(<Subagents />);
  await act(() => waitFor(c, (s) => s.topics.get("settings")?.phase === "live"));
  const field = () => host.querySelector("input[inputmode]") as HTMLInputElement;
  const enter = async (text: string) => {
    await act(async () => setValue(field(), text));
    await act(async () => field().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await settle();
  };
  const sent = () => calls("settings.update").map((r) => r.params.args);

  expect(field().value).toBe("6");
  for (const wrong of ["0", "2.5", "many", ""]) await enter(wrong);
  expect(sent()).toEqual([]);
  expect(host.textContent).toContain("Not saved: use a whole number");
  await enter("250");
  expect(sent()).toEqual([{ patch: { subagentsAtOnce: { perThread: 250 } } }]);
  await act(async () => (host.querySelector("input[type=checkbox]") as HTMLElement).click());
  await settle();
  expect(sent().at(-1)).toEqual({ patch: { subagentsAtOnce: { perThread: null } } });
});

it("never sends guidance past the limit, and keeps the text so it can be shortened", async () => {
  engine.handle("settings.update", (args, ctx) => {
    ctx.update("settings", "_", args.patch as Record<string, unknown>);
    return {};
  });
  const c = await mount(<Subagents />);
  await act(() => waitFor(c, (s) => s.topics.get("settings")?.phase === "live"));
  const area = () => host.querySelector("textarea") as HTMLTextAreaElement;
  const long = "x".repeat(GUIDANCE_MAX + 1);

  await act(async () => setValue(area(), long));
  await act(async () => area().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await settle();
  expect(calls("settings.update")).toHaveLength(0);
  expect(area().value).toBe(long);
  expect(host.textContent).toContain("1 character over the limit");

  await act(async () => setValue(area(), long.slice(1)));
  await act(async () => area().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await settle();
  expect(calls("settings.update")).toHaveLength(1);
});

it("doesn't let the engine's copy replace guidance that's still being typed", () => {
  let s = initialGuidance("Old guidance.");
  s = guidanceReducer(s, { type: "edit", text: "Use Haiku for searches." });
  // Another window saves something else meanwhile.
  s = guidanceReducer(s, { type: "engine", value: "From the other window." });
  expect(s.draft).toBe("Use Haiku for searches.");
  // Once in step again, the engine's later changes do come through.
  s = guidanceReducer(s, { type: "saveStart" });
  s = guidanceReducer(s, { type: "saveOk", text: "Use Haiku for searches." });
  s = guidanceReducer(s, { type: "engine", value: "Changed elsewhere." });
  expect(s.draft).toBe("Changed elsewhere.");
});

const provider = (id: string, displayName: string, extra: object = {}) => ({
  id,
  displayName,
  status: "ready",
  minVersion: "1.0.0",
  auth: { billing: "subscription", label: "Plan", fingerprint: `fp-${id}` },
  isolated: false,
  capabilities: {
    ...{ steer: true, interrupt: true, resume: true, approvals: true, questions: true },
    ...{ images: true, efforts: [], mythraTools: true, nativeSubagents: true, skills: "native" },
    permissionModes: [{ id: "ask", label: "Ask", level: "ask" }],
    signIn: true,
  },
  ...extra,
});

it("asks for the key before billing it, and goes back to the sign-in in one click", async () => {
  const label = "Anthropic API key";
  engine.put(
    "provider",
    provider("claude", "Claude Code", {
      apiKey: { label, saved: false },
      billingOptions: { selected: "subscription", signInLabel: "Your Claude sign-in" },
    }),
  );
  const order: string[] = [];
  engine.handle("providers.setKey", (_args, ctx) => {
    order.push("setKey");
    ctx.update("provider", "claude", { apiKey: { label, saved: true } });
    return {};
  });
  engine.handle("settings.update", (args, ctx) => {
    order.push(JSON.stringify(args.patch));
    ctx.update("settings", "_", args.patch as Record<string, unknown>);
    return {};
  });
  const c = await mount(<Providers />);
  await act(() => waitFor(c, (s) => s.topics.get("settings")?.phase === "live"));

  // Nothing changes until there's a key to bill.
  await act(async () => button("API key").click());
  await settle();
  expect(order).toEqual([]);
  const field = host.querySelector<HTMLInputElement>('input[type="password"]');
  await act(async () => setValue(field as HTMLInputElement, KEY));
  await act(async () => button("Save key").click());
  await settle();
  expect(order).toEqual(["setKey", '{"providers":{"claude":{"billing":"apiKey"}}}']);
  expect(everything()).not.toContain(KEY);

  await act(async () => button("Sign-in").click());
  await settle();
  expect(order.at(-1)).toBe('{"providers":{"claude":{"billing":"subscription"}}}');
  expect(calls("providers.clearKey")).toHaveLength(0);
});

it("doesn't call a provider ready while new threads would use an account that isn't signed in", async () => {
  const auth = { billing: "subscription", label: "Claude Max", fingerprint: "fp-main" };
  engine.put(
    "provider",
    provider("claude", "Claude Code", {
      accounts: [
        { id: "main", name: "Personal", main: true, default: false, status: "ready", auth },
        {
          ...{ id: "work", name: "Work", main: false, default: true, status: "signedOut" },
          auth: { billing: "unknown", label: "", fingerprint: "" },
        },
      ],
    }),
  );
  await mount(<Providers />);
  while (!host.textContent?.includes("Claude Code")) await settle();
  expect(host.textContent).toContain("New threads use Work");
  expect(host.textContent).not.toContain("Ready");
  button("Sign in");
});

it("shows which model writes titles automatically, and follows the providers", async () => {
  engine.put("provider", provider("codex", "Codex"));
  engine.put("provider", provider("claude", "Claude Code"));
  const claude = { provider: "claude", models: [{ id: "h", label: "Haiku 5.5" }], suggested: "h" };
  const codex = { provider: "codex", models: [{ id: "l", label: "GPT-6 Luna" }], suggested: "l" };
  let answer: unknown = {
    providers: [claude, codex],
    automatic: { provider: "codex", model: "l" },
  };
  engine.handle("titles.models", () => answer);
  await mount(<General />);
  const shows = async (text: string) => {
    while (!host.textContent?.includes(text)) await settle();
  };
  await shows("Automatic · GPT-6 Luna");

  // Codex signs out: the engine reports it again, and Settings asks who writes titles now.
  answer = { providers: [claude], automatic: { provider: "claude", model: "h" } };
  await act(async () =>
    engine.put("provider", provider("codex", "Codex", { status: "signedOut" })),
  );
  await shows("Automatic · Haiku 5.5");
  answer = { providers: [], automatic: null };
  await act(async () =>
    engine.put("provider", provider("claude", "Claude Code", { status: "signedOut" })),
  );
  await shows("Automatic · Off");
});

const SIGN_IN = "Your Claude sign-in";
const onKey = {
  auth: { billing: "apiKey", label: "Anthropic API key", fingerprint: "fp-key" },
  apiKey: { label: "Anthropic API key", saved: true },
  billingOptions: { selected: "apiKey", signInLabel: SIGN_IN },
};

it("shows spending limits only while a provider is billed to a key", async () => {
  // Signed in to a plan, with a key saved but not in use: nothing to limit.
  engine.put(
    "provider",
    provider("claude", "Claude Code", {
      apiKey: { label: "Anthropic API key", saved: true },
      billingOptions: { selected: "subscription", signInLabel: SIGN_IN },
    }),
  );
  const c = await mount(<Providers />);
  await act(() => waitFor(c, (s) => s.topics.get("usage")?.phase === "live"));
  await settle();
  expect(host.textContent).not.toContain("Spending limits");
  expect(host.textContent).not.toContain("Set limit");

  // Billed to the key now: the limits show, saying what they cover.
  await act(async () => engine.put("provider", provider("claude", "Claude Code", onKey)));
  await settle();
  await unfold("Spending limits");
  expect(host.textContent).toContain("For Claude Code, billed to your API key.");
  expect(
    [...host.querySelectorAll("button")].filter((b) => b.textContent === "Set limit"),
  ).toHaveLength(2);
});

it("keeps a limit set before the move, and changes it without dropping the others", async () => {
  engine.put("provider", provider("claude", "Claude Code", onKey));
  const periodStart = "2026-12-21T00:00:00.000Z";
  engine.put("budget", {
    ...{ id: "b-daily", scope: "daily", limitUsd: 20, spentUsd: 17, state: "warning" },
    periodStart,
  });
  engine.put("budget", {
    ...{ id: "b-month", scope: "monthly", limitUsd: 200, spentUsd: 40, state: "ok" },
    periodStart: "2026-12-01T00:00:00.000Z",
  });
  engine.handle("limits.set", () => ({}));
  const c = await mount(<Providers />);
  await act(() => waitFor(c, (s) => s.topics.get("settings")?.phase === "live"));
  await act(() => waitFor(c, (s) => s.entities.budget.size === 2));
  await settle();
  // What's left, by default (M3.37); the warning is the engine's, whichever way it reads.
  expect(host.textContent).toContain("$3.00 left of $20");
  expect(host.textContent).toContain("15% left: near the limit");
  expect(host.textContent).toContain("$160.00 left of $200");
  await act(async () => engine.put("settings", makeSettings({ rev: 2, usage: { show: "used" } })));
  await settle();
  expect(host.textContent).toContain("$17.00 of $20 used");
  expect(host.textContent).toContain("85% used: near the limit");
  expect(host.textContent).toContain("$40.00 of $200 used");

  // The daily row comes first.
  await act(async () => button("Change").click());
  const field = host.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
  expect(field?.value).toBe("20");
  await act(async () => setValue(field as HTMLInputElement, "25"));
  await act(async () => button("Save limit").click());
  await settle();
  const sent = calls("limits.set");
  expect(sent).toHaveLength(1);
  expect(sent[0]?.params.args).toEqual({
    budgets: [
      { id: "b-month", scope: "monthly", limitUsd: 200 },
      { id: "b-daily", scope: "daily", limitUsd: 25 },
    ],
  });
  // The revision the client holds: the choice above moved it to 2.
  expect((sent[0]?.params.cmd as { expectRev?: number } | undefined)?.expectRev).toBe(2);
});

it("shares usage counts until the switch is off, and DO_NOT_TRACK turns it off and says so", async () => {
  engine.doNotTrack = true;
  await mount(<Privacy />);
  await settle();
  const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]');
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  expect(toggle()?.disabled).toBe(true);
  expect(host.textContent).toContain("DO_NOT_TRACK");

  engine.doNotTrack = false;
  client?.close();
  await mount(<Privacy />);
  await settle();
  expect(toggle()?.getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).not.toContain("DO_NOT_TRACK");
  await act(async () => toggle()?.click());
  expect(calls("settings.update").at(-1)?.params.args).toEqual({
    patch: { usageCounts: { enabled: false } },
  });
});

it("says every field of the usage report, and the setup says the same behind What's shared", async () => {
  expect(Object.keys(RECEIVED).sort()).toEqual(Object.keys(UsageReport.shape).sort());
  // The words for `turns` are about these three.
  expect(Object.keys(UsageReport.shape.turns.element.shape)).toEqual([
    "provider",
    "model",
    "count",
  ]);
  await mount(<Privacy />);
  const lists = () => [...host.querySelectorAll("li")].map((li) => li.textContent);
  const inSettings = lists();
  expect(inSettings).toEqual(expect.arrayContaining(Object.values(RECEIVED)));
  expect(host.textContent).toContain("What we never receive");

  client?.close();
  await mount(<UsageCountsSetup />);
  expect(lists()).toEqual([]);
  await act(async () => button("What's shared").click());
  expect(lists()).toEqual(inSettings);
});
