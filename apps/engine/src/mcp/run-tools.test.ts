// The Run button's tools: a real engine with its Run feature, the scripted fake provider, and the
// MCP SDK client as the agent. What they guard: an agent below full access changes and starts
// nothing the user didn't approve, an approval is good for one act, and what it saves is what runs.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Request, RunConfig } from "@mythra/protocol";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { call, McpFixture, until } from "./testing.ts";

const script: FakeScript = {
  permissionModes: [
    { id: "ask", label: "Ask", level: "ask" },
    { id: "full", label: "Full access", level: "full" },
  ],
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

async function started(mode: "ask" | "full") {
  const fx = await McpFixture.start({ parent: script, child: script, checks: true });
  f = fx;
  writeFileSync(
    join(fx.projectDir, "serve.js"),
    "require('fs').writeFileSync('ran.txt', 'x'); console.log('on http://localhost:5199/'); setInterval(() => {}, 1000);",
  );
  const thread = await fx.parentRunning("go", mode);
  const agent = await fx.client(thread.server);
  const asked = (action: string) =>
    until(async () =>
      (await fx.thread(thread.threadId)).requests.find(
        (r) => r.state === "open" && r.prompt.kind === "runControl" && r.prompt.action === action,
      ),
    );
  const answer = (r: Request, approve: boolean, remember?: "thread") =>
    fx.ok(
      "request.answer",
      {
        requestId: r.id,
        answer: { kind: "runControl", approve, ...(remember ? { remember } : {}) },
      },
      r.rev,
    );
  const saved = async () =>
    (
      (await fx.engine.snapshot("project", { projectId: fx.projectId })).snapshot as {
        runConfig: RunConfig;
      }
    ).runConfig.commands;
  const snap = () => fx.thread(thread.threadId);
  return { fx, agent, asked, answer, saved, snap, ran: join(fx.projectDir, "ran.txt") };
}

const server = { name: "Dev server", command: "node serve.js" };

describe("Run tools", () => {
  it("ask the user below full access, for each change and each start, and act once per approval", async () => {
    const { agent, asked, answer, saved, snap, ran } = await started("ask");

    const no = call(agent, "mythra_run_commands", { save: [server] });
    const first = await asked("save");
    expect(first.prompt).toMatchObject({ save: [{ name: "Dev server", run: "node serve.js" }] });
    await answer(first, false);
    expect((await no).body).toMatchObject({ status: "declined", commands: [] });
    expect(await saved()).toEqual([]);

    const yes = call(agent, "mythra_run_commands", { save: [server] });
    const second = await asked("save");
    await answer(second, true);
    expect((await yes).body).toMatchObject({ status: "ok", commands: [{ default: true }] });
    expect(await saved()).toMatchObject([{ name: "Dev server", run: "node serve.js" }]);
    // The used approval doesn't start or save anything again.
    const again = await call(agent, "mythra_run_commands", { requestId: second.id });
    expect(again.body).toMatchObject({ code: "not_found" });
    expect((await snap()).items).toContainEqual(
      expect.objectContaining({
        notice: "runCommands",
        text: "Set the Run command Dev server (node serve.js)",
      }),
    );

    const start = call(agent, "mythra_run_start");
    const third = await asked("start");
    expect(existsSync(ran)).toBe(false);
    await answer(third, true, "thread");
    expect((await start).body).toMatchObject({
      status: "running",
      links: ["http://localhost:5199/"],
    });
    expect((await snap()).runSessions[0]).toMatchObject({
      name: "Dev server",
      startedBy: { kind: "agent" },
    });

    // Its own Run it may stop; the grant covers starting again, and never a new command.
    expect((await call(agent, "mythra_run_stop")).body).toEqual({ status: "stopping" });
    await until(async () => (await snap()).runSessions.every((r) => r.status === "exited"));
    expect((await snap()).runSessions[0]?.stopped).toBe(true);
    expect((await call(agent, "mythra_run_start")).body).toMatchObject({ status: "running" });
    const more = call(agent, "mythra_run_commands", { save: [{ name: "Tests", command: "x" }] });
    await answer(await asked("save"), false);
    await more;
    expect(await saved()).toHaveLength(1);
  });

  // I-S4: one approval does what the user saw.
  it("start nothing when the approved command was edited meanwhile", async () => {
    const { fx, agent, asked, answer, saved, snap, ran } = await started("ask");
    const edit = (save: object) =>
      fx.ok("runConfig.edit", { projectId: fx.projectId, save: [save] });
    await edit({ name: "Dev server", run: "node safe.js", beforeEachRun: null });

    const start = call(agent, "mythra_run_start");
    const request = await asked("start");
    expect(request.prompt).toMatchObject({ command: "node safe.js" });
    const [{ id } = { id: "" }] = await saved();
    await edit({ id, name: "Dev server", run: "node serve.js", beforeEachRun: null });
    await answer(request, true);
    expect((await start).body).toMatchObject({ code: "invalid_state" });
    expect((await snap()).runSessions).toEqual([]);
    expect(existsSync(ran)).toBe(false);
  });

  it("with full access save without asking, replace by name, and report a command that fails", async () => {
    const { agent, saved, snap } = await started("full");
    const broken = {
      name: "Tests",
      command: "node -e \"console.error('no such module');process.exit(3)\"",
    };
    await call(agent, "mythra_run_commands", { save: [server, broken] });
    await call(agent, "mythra_run_commands", {
      save: [{ ...server, name: "dev SERVER", url: "http://localhost:5199/admin" }],
    });
    expect(await saved()).toMatchObject([
      { url: "http://localhost:5199/admin" },
      { name: "Tests" },
    ]);

    const run = await call(agent, "mythra_run_start", { name: "tests" });
    expect(run.body).toMatchObject({ status: "exited", exitCode: 3 });
    expect(String(run.body.output)).toContain("no such module");
    expect((await snap()).requests).toEqual([]);

    const after = await call(agent, "mythra_run_commands", { remove: ["Dev server"] });
    expect(after.body).toMatchObject({ commands: [{ name: "Tests", default: true }] });
  });
});
