// @vitest-environment happy-dom
// Pushing and merging on GitHub from the app. Guards what would send something the user didn't choose: a
// push goes out only for a press, once for a double one, with exactly the commit the words were about;
// it isn't offered when the remote has commits the branch doesn't; and a pull request is merged only once
// its dialog is confirmed, at the commit shown, GitHub's own way of merging first. And a link the browser
// doesn't open says so, here and beside a provider's key.
import type { EntityOf, MythraClient } from "@mythra/client";
import {
  connectToFake,
  FAKE_CAPABILITIES,
  FakeEngine,
  FakeRpcError,
  makeThread,
  waitFor,
} from "@mythra/client/test-support";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { GitHubGroup } from "../project/GitHubGroup.tsx";
import { MergePullRequest } from "../receipt/MergePullRequest.tsx";
import { PushLanded } from "../receipt/PushLanded.tsx";
import { ProviderKey } from "../settings/ProviderKey.tsx";
import { until } from "../testing/until.ts";
import { ToastProvider } from "../ui/Toast.tsx";
import { canPush, type Remote, remoteWords } from "./remote.ts";

const COMMIT = "8c1e2d3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d";
const TIP = "1c1e2d3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d";
const ahead: Remote = {
  branch: "main",
  commit: COMMIT,
  remote: "origin",
  remoteBranch: "main",
  repo: "acme/web",
  url: "https://github.com/acme/web",
  tip: TIP,
  ahead: 2,
  behind: 0,
  problem: null,
  signIn: false,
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
  engine = new FakeEngine({ capabilities: [...FAKE_CAPABILITIES, "remotes"] });
  client = connectToFake(engine).client;
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === text,
  );
const sent = (method: string) => engine.requests.filter((r) => r.method === method);
async function show(node: ReactNode) {
  await act(() => waitFor(client, (s) => s.connection.phase === "ready"));
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <ToastProvider>{node}</ToastProvider>
      </EngineContext>,
    );
  });
}

it("pushes what's on screen, once, and only when asked", async () => {
  let now = ahead;
  engine.handle("git.remote", () => now);
  engine.handle("git.push", () => {
    now = { ...ahead, tip: COMMIT, ahead: 0 };
    return { state: "pushed", problem: null, signIn: false };
  });
  await show(<PushLanded projectId="prj_1" target="main" />);
  await until(() => button("Push to GitHub"));
  expect(sent("git.push")).toHaveLength(0);
  await act(async () => {
    button("Push to GitHub")?.click();
    button("Push to GitHub")?.click();
  });
  await until(() => document.body.textContent?.includes("GitHub has everything on main."));
  expect(button("Push to GitHub")).toBeUndefined();
  expect(sent("git.push")).toHaveLength(1);
  expect(sent("git.push")[0]?.params).toMatchObject({
    args: { projectId: "prj_1", branch: "main", commit: COMMIT, tip: TIP },
  });
});

it("offers to trust the project where a push was refused over that", async () => {
  engine.handle("git.remote", () => ahead);
  const why = "This project isn't trusted.";
  engine.handle("git.push", () => ({ state: "failed", problem: why, signIn: false, trust: true }));
  engine.handle("project.trust", () => ({}));
  engine.put("project", {
    ...{ id: "prj_1", rev: 1, name: "acme", path: "C:/acme", hostId: engine.world.hostId },
    ...{ kind: "git", state: "ready", trusted: false, worktreeSetupCommand: null },
    createdAt: "2026-12-22T08:00:00.000Z",
  } as EntityOf<"project">);
  await show(<PushLanded projectId="prj_1" target="main" />);
  await until(() => button("Push to GitHub"));
  expect(button("Trust this project")).toBeUndefined();
  await act(async () => button("Push to GitHub")?.click());
  await until(() => button("Trust this project"));
  expect(document.body.textContent).toContain(why);
  await act(async () => button("Trust this project")?.click());
  await until(() => !document.body.textContent?.includes(why));
  expect(sent("project.trust")[0]?.params).toMatchObject({
    args: { projectId: "prj_1", trusted: true },
  });
  expect(sent("git.push")).toHaveLength(1);
});

it("says why a link didn't open in the browser, and shows it to copy", async () => {
  engine.handle("git.remote", () => ahead);
  engine.handle("host.openUrl", () => {
    throw new FakeRpcError("INVALID_STATE", "couldn't start rundll32.exe");
  });
  const project = { id: "prj_1", kind: "git", state: "ready" } as EntityOf<"project">;
  const keys = "https://console.example.com/keys";
  const apiKey = { label: "API key", saved: false, getKeyUrl: keys };
  const provider = { id: "claude", displayName: "Claude Code", status: "ready", apiKey };
  const cases = [
    ["Open on GitHub", ahead.url, <GitHubGroup key="github" project={project} />],
    ["Get a key", keys, <ProviderKey key="key" provider={provider as EntityOf<"provider">} />],
  ] as const;
  for (const [label, url, node] of cases) {
    await show(node);
    await until(() => button(label));
    await act(async () => button(label)?.click());
    await until(() => button("Copy link"));
    const said = document.body.querySelector("[role=alert]")?.textContent;
    expect(said).toContain("rundll32.exe");
    expect(said).toContain(url);
  }
});

it("offers no push over someone else's commits, or when the remote couldn't be asked", () => {
  expect(canPush(ahead)).toBe(true);
  expect(canPush({ ...ahead, behind: 1 })).toBe(false);
  expect(remoteWords({ ...ahead, behind: 1 })).toContain("Bring those in first");
  expect(canPush({ ...ahead, tip: null, ahead: 0, problem: "No answer." })).toBe(false);
  // A branch that isn't there yet.
  expect(canPush({ ...ahead, tip: null, ahead: 0 })).toBe(true);
});

it("merges a pull request once it's confirmed, at the commit shown", async () => {
  const thread = makeThread({
    id: "thr_PR",
    rev: 7,
    review: "kept",
    keptCommit: COMMIT,
    land: {
      ...{ id: "lnd_1", mode: "pr", target: "main", state: "prOpen", step: null, source: COMMIT },
      pr: { state: "open", repo: "acme/web", base: "main", number: 4 },
      startedAt: "2026-12-23T12:00:00.000Z",
      updatedAt: "2026-12-23T12:00:00.000Z",
    },
  });
  engine.handle("land.pullRequest", () => ({
    ...{ state: "open", number: 4, title: "Rate limit", repo: "acme/web", base: "main" },
    ...{ head: COMMIT, methods: ["squash", "merge"], blocked: null, warning: null },
  }));
  engine.handle("land.mergePullRequest", () => ({ state: "landed", unknown: false }));
  await show(<MergePullRequest thread={thread} />);
  await act(async () => button("Merge pull request")?.click());
  await until(() => button("Squash and merge")?.disabled === false);
  expect(sent("land.mergePullRequest")).toHaveLength(0);
  await act(async () => {
    button("Squash and merge")?.click();
    button("Squash and merge")?.click();
  });
  await until(() => sent("land.mergePullRequest").length > 0);
  expect(sent("land.mergePullRequest")).toHaveLength(1);
  expect(sent("land.mergePullRequest")[0]?.params).toMatchObject({
    cmd: { expectRev: 7 },
    args: { threadId: "thr_PR", method: "squash", head: COMMIT },
  });
});
