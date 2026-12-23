// The engine's feature ports, driven through `dispatch` like a client would: each test guards a
// behaviour the plan names (Run's setup gate and tree kill, spending holds only for API-key
// billing, the voice key never leaving the key store, file-revision conflicts, Relay changes
// reaching the next session).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContextPreview, ProjectId, RunSession, ThreadSnapshot } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

let h: FeatureHarness;

interface Started {
  runSessionId: string;
  outputId: string;
}

afterEach(async () => {
  await h?.close();
});

async function runSession(threadId: string, id: string): Promise<RunSession | undefined> {
  const snap = (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
  return snap.runSessions.find((s) => s.id === id);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function setRun(projectId: string, run: string, beforeEachRun: string | null) {
  await h.ok("runConfig.edit", { projectId, save: [{ name: "App", run, beforeEachRun }] });
}

describe("Run", () => {
  it("never starts the Run command when Before each run fails (S5)", async () => {
    h = await FeatureHarness.start();
    const projectId = await h.project();
    writeFileSync(join(h.projectDir, "setup.js"), "process.exit(3);\n");
    writeFileSync(join(h.projectDir, "app.js"), "require('fs').writeFileSync('ran.txt', 'x');\n");
    await setRun(projectId, "node app.js", "node setup.js");
    const { threadId } = await h.thread(projectId);

    const { runSessionId } = await h.ok<Started>("runSession.start", { threadId });
    const s = await until(async () => {
      const r = await runSession(threadId, runSessionId);
      return r?.status === "failed" ? r : null;
    });

    expect(s.failedPhase).toBe("setup");
    expect(existsSync(join(h.projectDir, "ran.txt"))).toBe(false);
  });

  it("streams output with links, and Stop kills the whole process tree", async () => {
    h = await FeatureHarness.start();
    const projectId = await h.project();
    writeFileSync(
      join(h.projectDir, "tree.js"),
      [
        "const { spawn } = require('child_process');",
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        "require('fs').writeFileSync('pids.json', JSON.stringify([process.pid, child.pid]));",
        "console.log('listening on http://localhost:5173/');",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    await setRun(projectId, "node tree.js", null);
    const { threadId } = await h.thread(projectId);

    const { runSessionId, outputId } = await h.ok<Started>("runSession.start", { threadId });
    const pidFile = join(h.projectDir, "pids.json");
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0);
    const pids = JSON.parse(readFileSync(pidFile, "utf8")) as number[];
    const running = await until(async () => {
      const r = await runSession(threadId, runSessionId);
      return r?.status === "running" && r.links.length > 0 ? r : null;
    });
    expect(running.links[0]).toMatchObject({ kind: "url", target: "http://localhost:5173/" });
    expect(running.url).toBe("http://localhost:5173/");
    const out = await until(async () => {
      const snap = (await h.engine.snapshot("output", { outputId })).snapshot as { tail: string };
      return snap.tail.includes("listening on") ? snap : null;
    });
    expect(out.tail).toContain("http://localhost:5173/");
    expect(pids.every(alive)).toBe(true);

    await h.ok("runSession.stop", { runSessionId });
    await until(async () => (await runSession(threadId, runSessionId))?.status === "exited");
    await until(() => pids.every((p) => !alive(p)));
  });
});

describe("spending limits", () => {
  it("hold a new paid turn only for API-key billing", async () => {
    h = await FeatureHarness.start();
    const projectId = await h.project();
    await h.ok(
      "limits.set",
      { budgets: [{ scope: "daily", limitUsd: 0 }] },
      { expectRev: await h.rev("settings") },
    );
    await until(async () => {
      const snap = (await h.engine.snapshot("usage")).snapshot as {
        budgets: { state: string }[];
      };
      return snap.budgets[0]?.state === "reached";
    });

    // codex bills an API key in this harness: the first message waits, held (Q1b).
    const paid = await h.thread(projectId, "codex", "hello");
    expect(paid.turnId).toBeNull();
    const snap = (await h.engine.snapshot("thread", { threadId: paid.threadId }))
      .snapshot as ThreadSnapshot;
    expect(snap.queue).toHaveLength(1);
    expect(snap.queue[0]).toMatchObject({ state: "held", hold: { reason: "spendingLimit" } });
    const again = await h.ok<{ queueEntryId?: string; turnId?: string }>("turn.send", {
      threadId: paid.threadId,
      input: { text: "and again" },
    });
    expect(again.queueEntryId).toBeDefined();

    // claude bills a subscription: budgets never apply.
    const free = await h.thread(projectId, "claude", "hello");
    expect(free.turnId).not.toBeNull();
  });
});

describe("voice", () => {
  it("never puts the key in an event, a receipt, a log line or an error", async () => {
    h = await FeatureHarness.start();
    const key = `sk-test-${"k3y".repeat(12)}`;
    const replies: unknown[] = [];
    replies.push(await h.dispatch("voice.setKey", { provider: "openai", key }));
    replies.push(await h.query("voice.status", {}));
    const clip = {
      audioBase64: Buffer.from("RIFF fake audio").toString("base64"),
      mime: "audio/wav",
      durationMs: 1200,
    };

    // An upstream that echoes the key in its error must not get it back to anyone.
    h.respond = () =>
      Response.json({ error: { message: `Incorrect API key provided: ${key}` } }, { status: 401 });
    const failed = await h.dispatch("voice.transcribe", clip);
    expect(failed.ok).toBe(false);
    replies.push(failed);
    h.respond = () => Response.json({ text: "hello there" });
    expect(await h.ok("voice.transcribe", clip)).toEqual({ text: "hello there" });
    expect(h.upstream.at(-1)?.authorization).toBe(`Bearer ${key}`);

    const tables = await h.engine.store.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    const rows = await Promise.all(
      tables.map((t) => h.engine.store.all(`SELECT * FROM "${t.name}"`)),
    );
    const logs = h.errors.map(
      (e) => `${e.message} ${String(e.err)} ${(e.err as Error)?.stack ?? ""}`,
    );
    for (const text of [JSON.stringify(replies), JSON.stringify(rows), logs.join("\n")]) {
      expect(text).not.toContain(key);
    }
  });
});

describe("project instructions", () => {
  it("refuse a write over a file that changed since it was read", async () => {
    h = await FeatureHarness.start();
    const projectId = await h.project();
    const first = await h.ok<{ revision: string }>("instructions.write", {
      projectId,
      relPath: "AGENTS.md",
      text: "# Rules\n",
      expectedRevision: null,
    });
    writeFileSync(join(h.projectDir, "AGENTS.md"), "# Edited elsewhere\n");

    const stale = await h.dispatch("instructions.write", {
      projectId,
      relPath: "AGENTS.md",
      text: "# Mine\n",
      expectedRevision: first.revision,
    });

    expect(stale.ok ? null : stale.error.data.code).toBe("REVISION_CONFLICT");
    expect(readFileSync(join(h.projectDir, "AGENTS.md"), "utf8")).toBe("# Edited elsewhere\n");
  });
});

describe("Agent Relay", () => {
  it("shows a changed skill or global file in the next preview and session context", async () => {
    h = await FeatureHarness.start();
    const projectId = await h.project();
    const params = { projectId, provider: "codex", isolated: true };
    const before = await h.query<ContextPreview>("relay.preview", params);
    expect(before.skills.map((s) => s.name)).not.toContain("deploy");

    // What Relay does on a sync: a skill folder and the user's global instructions change.
    const env = h.relayEnv;
    const skill = join(env.home, ".agents", "skills", "deploy");
    mkdirSync(skill, { recursive: true });
    writeFileSync(
      join(skill, "SKILL.md"),
      "---\nname: deploy\ndescription: Ship it\n---\nSteps.\n",
    );
    mkdirSync(env.codexHome ?? "", { recursive: true });
    writeFileSync(join(env.codexHome ?? "", "AGENTS.md"), "Always answer in French.\n");

    const after = await h.query<ContextPreview>("relay.preview", params);
    expect(after.skills).toContainEqual(
      expect.objectContaining({ name: "deploy", visibility: "native" }),
    );
    expect(after.layers).toContainEqual(
      expect.objectContaining({ kind: "globalInstructions", origin: "injected" }),
    );
    const ctx = await h.features.relay?.sessionContext?.({
      provider: "codex",
      cwd: h.projectDir,
      isolated: true,
      projectId: projectId as ProjectId,
      projectPath: h.projectDir,
    });
    expect(ctx?.instructions.join("\n")).toContain("Always answer in French.");

    // A skill the project's agent config disables is hidden and named as off-limits.
    await h.ok("projectConfig.setPersonal", {
      projectId,
      layer: { skills: { disabled: ["deploy"] } },
      expectedRev: 0,
    });
    const disabled = await h.query<ContextPreview>("relay.preview", params);
    expect(disabled.skills.find((s) => s.name === "deploy")?.visibility).toBe("hidden");
  });
});
