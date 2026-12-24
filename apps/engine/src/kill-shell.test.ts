// M1.9, M1's deliverable: "the shell is killed and reopened, the approval is answered exactly
// once". With real processes: the app starts the engine through mythra-spawn, as the shell does, is
// killed while the agent waits for an approval, and is opened again; the engine and the agent went
// on without it. Needs a current mythra-spawn build; skips cleanly without one. The window's side
// alone runs in-process, and always.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import type { MythraClient } from "@mythra/client";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { BINDING, removeHome, startTestEngine, until } from "./test-support.ts";
import {
  descendants,
  describeProcs,
  findSpawnHelper,
  httpCall,
  processTable,
  readEngineInfo,
  untilGone,
} from "./testing/engine-process.ts";
import type { Window } from "./testing/fake-shell.ts";
import { KillFixture, newRepo } from "./testing/kill-fixture.ts";

const FAKE_SHELL = fileURLToPath(new URL("./testing/fake-shell.ts", import.meta.url));
const ALLOW = { kind: "approval", optionId: "allow" } as const;
const helper = findSpawnHelper();

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** Answers in the reopened window: once for a command sent twice, and refused for a second one. */
async function answerOnce(window: MythraClient, requestId: string, rev: number): Promise<void> {
  const args = { requestId, answer: ALLOW };
  const once = { commandId: window.newCommandId(), expectRev: rev };
  const first = await window.call("request.answer", args, once);
  const resent = await window.call("request.answer", args, once);
  expect(resent).toMatchObject({ duplicate: true, result: first.result });
  await expect(window.call("request.answer", args, { expectRev: rev })).rejects.toMatchObject({
    code: "REQUEST_ALREADY_CLAIMED",
  });
}

describe("the app killed mid-approval", () => {
  it.skipIf("skip" in helper)(
    "leaves its engine and the agent at work; the reopened one answers once, and quitting ends them",
    async () => {
      const f = new KillFixture((helper as { bin: string }).bin);
      cleanups.push(() => f.close());
      const project = join(f.root, "project");
      newRepo(project);
      const script = {
        turns: [turn().process().approval("a1", "Run it", "echo hi").text("done").end()],
      };
      const app = spawn(process.execPath, [FAKE_SHELL, project], {
        env: {
          ...process.env,
          ...f.env,
          MYTHRA_HOME: f.home,
          MYTHRA_FAKE_SCRIPTS: JSON.stringify({ codex: script }),
        },
        stdio: ["ignore", "pipe", "inherit"],
        windowsHide: true,
      });
      const [line] = (await once(createInterface(app.stdout), "line")) as [string];
      const { enginePid, threadId, turnId } = JSON.parse(line) as Window;
      app.kill("SIGKILL");
      await once(app, "exit");

      // The engine, its provider (behind mythra-spawn) and the provider's own process.
      const table = processTable();
      const engine = table.get(enginePid);
      const tree = [...(engine ? [engine] : []), ...descendants(enginePid, table)];
      expect(tree.length, describeProcs(tree)).toBeGreaterThanOrEqual(4);

      f.client.subscribe("thread", { threadId });
      const request = await f.openRequest(threadId);
      expect(f.turnRow(turnId)).toMatchObject({ status: "running" });
      await answerOnce(f.client, request.id, Number(request.rev));
      await f.until("the turn", () => f.turnRow(turnId)?.status === "completed");
      expect(f.calls(enginePid)).toEqual(["open codex", "send codex go", "answer codex"]);

      const { pid, port, bootstrapSecret } = readEngineInfo(f.home);
      expect(pid).toBe(enginePid);
      await httpCall(port, bootstrapSecret, "POST", "/admin/drain", {
        secret: true,
        body: { mode: "stop" },
      });
      const left = await untilGone(tree);
      expect(left, `left after quitting:\n${describeProcs(left)}`).toEqual([]);
    },
  );

  it("the window's side: its socket cut, the next window shows the approval and answers it once", async () => {
    let socket: Duplex | null = null;
    const e = await startTestEngine({
      script: { turns: [turn().approval("a1", "Run it", "echo hi").text("done").end()] },
      ws: { onSocket: (s) => (socket ??= s) },
    });
    cleanups.push(async () => {
      await e.stop();
      removeHome(e.home);
    });
    const old = e.client();
    cleanups.push(() => old.close());
    const { projectId } = (await old.call("project.add", { path: e.projectDir })).result as {
      projectId: string;
    };
    const { threadId, turnId } = (
      await old.call("thread.create", {
        projectId,
        binding: BINDING,
        checkout: { kind: "projectFolder" },
        message: { text: "go" },
      })
    ).result as { threadId: string; turnId: string };
    old.subscribe("thread", { threadId });
    const openIn = (c: MythraClient) =>
      until(() =>
        [...c.store.getSnapshot().entities.request.values()].find((r) => r.state === "open"),
      );
    await openIn(old);
    // The window dies: its socket is gone without a close frame, and it never comes back.
    (socket as Duplex | null)?.destroy();
    old.close();

    const reopened = e.client();
    cleanups.push(() => reopened.close());
    reopened.subscribe("thread", { threadId });
    const request = await openIn(reopened);
    await answerOnce(reopened, request.id, Number(request.rev));
    await until(
      () => reopened.store.getSnapshot().entities.turn.get(turnId)?.status === "completed",
    );
    expect(e.counts).toMatchObject({ sends: 1, responds: 1 });
  });
});
