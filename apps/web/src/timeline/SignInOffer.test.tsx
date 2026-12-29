// @vitest-environment happy-dom
// A turn stopped by a signed-out provider said "Sign in with its own app, then check again", which
// meant a terminal. The turn itself offers it now (U2): one click signs in the account the turn ran on,
// it isn't "Signed in" before the engine says that sign-in is done, and nothing is sent again by itself.
import type { MythraClient } from "@mythra/client";
import { FakeEngine, makeThread, makeTurn, waitFor } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext, useSelector } from "../data/hooks.ts";
import { SignInHost } from "../signin/SignInDialog.tsx";
import { asked } from "../signin/signin.ts";
import { until } from "../testing/until.ts";
import { EndedRow } from "./Records.tsx";

const auth = { billing: "subscription", label: "Claude Max", fingerprint: "fp" };
const account = { main: false, default: false, status: "ready", auth };
const provider = {
  ...{ id: "claude", displayName: "Claude Code", status: "ready", minVersion: "1.0.0", auth },
  isolated: false,
  accounts: [
    { ...account, id: "main", name: "Personal", main: true, default: true },
    { ...account, id: "work", name: "Work", email: "sam@acme.example" },
  ],
  capabilities: {
    ...{ steer: true, interrupt: true, resume: true, approvals: true, questions: true },
    ...{ images: true, efforts: [], mythraTools: true, nativeSubagents: true, skills: "native" },
    permissionModes: [{ id: "ask", label: "Ask", level: "ask" }],
    signIn: true,
  },
};
const thread = makeThread({ id: "thr_A" });
const refused = makeTurn({
  ...{ id: "trn_1", threadId: "thr_A", seq: 1, status: "failed" },
  binding: { ...thread.binding, provider: "claude", billing: "subscription", account: "work" },
  error: { kind: "auth", message: "Login expired · Please run /login" },
  endedAt: "2026-12-29T10:00:00.000Z",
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
  engine.put("provider", provider);
  engine.put("thread", thread);
  engine.put("turn", refused);
});

afterEach(async () => {
  await act(async () => {
    asked.set(null);
    root.unmount();
  });
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

function Row() {
  const turn = useSelector((s) => s.entities.turn.get(refused.id));
  return turn ? <EndedRow turn={turn} /> : null;
}

const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find((b) => b.textContent === text);
const page = () => document.body.textContent ?? "";

it("signs in the account the turn ran on, and sends nothing again", async () => {
  const run = { id: "trm_1", accountId: "work", startedAt: "2026-12-29T10:01:00.000Z" };
  const show = (more: object) =>
    act(async () => engine.put("provider", { ...provider, signIns: [{ ...run, ...more }] }));
  engine.handle("accounts.signIn", () => ({ signInId: run.id }));
  engine.handle("accounts.cancelSignIn", () => ({}));
  client = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
  client.subscribe("thread", { threadId: thread.id });
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <Row />
        <SignInHost />
      </EngineContext>,
    ),
  );
  await act(() => waitFor(client, (s) => s.topics.get("thread:thr_A")?.phase === "live"));
  const offer = await until(() => button("Sign in"));
  expect(page()).toContain("Claude Code (Work) needs you to sign in again.");
  expect(engine.requests.some((r) => r.method === "accounts.signIn")).toBe(false);

  await act(async () => offer.click());
  await show({ state: "browser", url: "https://claude.ai/login" });
  await until(() => page().includes("Finish signing in in your browser"));
  expect(page()).toContain("you stay signed in as sam@acme.example");
  expect(page()).not.toContain("Signed in as");

  await show({ state: "done", who: "sam@acme.example", endedAt: "2026-12-29T10:02:00.000Z" });
  await until(() => host.textContent?.includes("Nothing was sent again."));
  expect(page()).toContain("Signed in as sam@acme.example");
  const args = engine.requests.filter((r) => r.method === "accounts.signIn");
  expect(args.map((r) => r.params.args)).toMatchObject([{ provider: "claude", accountId: "work" }]);
  expect(engine.requests.some((r) => r.method.startsWith("turn."))).toBe(false);
});
