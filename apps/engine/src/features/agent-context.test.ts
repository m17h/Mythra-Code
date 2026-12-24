// "What this agent sees" and the exactly-once fixture (PLAN.md §3, M3.6), on a real engine with the
// subprocess fake provider in both slots. Each session must get every injected layer (Relay's
// global file, the skills index, Mythra's tool instructions, the sub-agent guidance) exactly once,
// and never a file the provider reads itself, on its first open, while it is reused, when an edit
// reopens it, and on the resume after an engine restart. The adapters' own wire is covered by each
// provider's exactly-once test (provider-claude, provider-codex).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { engine } from "@mythra/core";
import type { AgentContext, Turn } from "@mythra/protocol";
import { relayConfigDir } from "@mythra/relay";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

let h: FeatureHarness;
afterEach(async () => {
  await h?.close();
});

const TOOLS = "## Mythra tools\nMARK-TOOLS: report with mythra_report.";
const GUIDANCE = "MARK-GUIDANCE: use Haiku for quick searches.";

/** A stand-in for the `/mcp` endpoint: the same blocks every session, no credential. */
const agentTools: engine.AgentToolsPort = {
  sessionOpening: () => ({
    mcpServers: [{ name: "mythra", url: "http://127.0.0.1:1/mcp", headers: { A: "secret" } }],
    instructions: [TOOLS],
    release: () => {},
  }),
  preview: () => ({
    mcpServers: [{ name: "mythra", url: "http://127.0.0.1:1/mcp" }],
    instructions: [TOOLS],
  }),
};

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function skill(dir: string, name: string): void {
  write(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: Does ${name}.\n---\n`);
}

/**
 * Relay sends each provider a global file and a skills folder it doesn't read by itself (both need
 * injection), next to the files and skills each provider finds natively.
 */
function relaySetup(): void {
  const { home } = h.relayEnv;
  const agent = (id: string) => ({
    enabled: true,
    skillsDir: join(home, "relay-skills", id),
    globalFilePath: join(home, "relay", `${id}-global.md`),
  });
  write(
    join(relayConfigDir(h.relayEnv), "settings.json"),
    JSON.stringify({
      libraryPath: join(home, "no-library"),
      agents: { claude: agent("claude"), codex: agent("codex") },
    }),
  );
  for (const id of ["claude", "codex"]) {
    write(join(home, "relay", `${id}-global.md`), `MARK-RELAY-GLOBAL-${id}\n`);
    skill(join(home, "relay-skills", id), `relay-skill-${id}`);
  }
  write(join(home, ".claude", "CLAUDE.md"), "MARK-NATIVE-USER-CLAUDE\n");
  write(join(home, ".codex", "AGENTS.md"), "MARK-NATIVE-USER-CODEX\n");
  skill(join(home, ".claude", "skills"), "native-claude-skill");
  skill(join(home, ".agents", "skills"), "native-codex-skill");
  write(join(h.projectDir, "CLAUDE.md"), "MARK-NATIVE-PROJECT-CLAUDE\n");
  write(join(h.projectDir, "AGENTS.md"), "MARK-NATIVE-PROJECT-AGENTS\n");
}

const count = (text: string, needle: string) => text.split(needle).length - 1;

async function settled(threadId: string, n: number): Promise<void> {
  await until(async () => {
    const { turns } = await h.query<{ turns: Turn[] }>("thread.turns", { threadId });
    return turns.length === n && turns.every((t) => t.status === "completed");
  });
}

async function send(threadId: string, text: string, n: number): Promise<void> {
  await h.ok("turn.send", { threadId, input: { text } });
  await settled(threadId, n);
}

describe("what each provider session gets", () => {
  for (const provider of ["claude", "codex"] as const) {
    it(`${provider}: every layer exactly once, on open, reuse, reopen and resume`, async () => {
      h = await FeatureHarness.start({ agentTools });
      relaySetup();
      await h.ok(
        "settings.update",
        { patch: { subagentGuidance: GUIDANCE, titles: { enabled: false } } },
        { expectRev: await h.rev("settings") },
      );
      const projectId = await h.project();
      const { threadId } = await h.thread(projectId, provider, "first");
      await settled(threadId, 1);

      const sessions = () => h.opened.filter((o) => o.provider === provider);
      const expectOnce = (i: number) => {
        const call = sessions()[i];
        const text = (call?.options.instructions ?? []).join("\n\n");
        // Injected: once each.
        expect(count(text, `MARK-RELAY-GLOBAL-${provider}`)).toBe(1);
        // One skills-index line for the skill this provider can't find itself.
        expect(count(text, `- relay-skill-${provider}:`)).toBe(1);
        expect(count(text, "MARK-TOOLS")).toBe(1);
        expect(count(text, "MARK-GUIDANCE")).toBe(1);
        // Native: never injected on top of the provider's own load (CODEX-041).
        for (const m of ["NATIVE-USER", "NATIVE-PROJECT", "native-"]) {
          expect(count(text, m)).toBe(0);
        }
        // A skill other than this provider's is no business of this session.
        const other = provider === "claude" ? "codex" : "claude";
        expect(count(text, `relay-skill-${other}`)).toBe(0);
        return call;
      };

      expect(expectOnce(0)?.resumeId).toBeNull();
      const ctx = await h.query<AgentContext>("thread.agentContext", { threadId });
      expect(ctx.session).toMatchObject({ live: true, resumed: false });
      expect(new Set(ctx.layers.map((l) => l.id)).size).toBe(ctx.layers.length);
      expect(ctx.layers.every((l) => l.change === "same")).toBe(true);
      expect(ctx.layers.map((l) => l.kind)).toEqual(
        expect.arrayContaining([
          "globalInstructions",
          "skillsIndex",
          "agentTools",
          "subagentGuidance",
        ]),
      );
      const projectFile = provider === "claude" ? "CLAUDE.md" : "AGENTS.md";
      const native = ctx.layers.find((l) => l.id === `file:${join(h.projectDir, projectFile)}`);
      expect(native).toMatchObject({ origin: "native", kind: "projectInstructions" });
      expect(native?.text).toBeUndefined();
      expect(ctx.mcpServers).toEqual([expect.objectContaining({ name: "mythra", change: "same" })]);
      expect(JSON.stringify(ctx)).not.toContain("secret");
      const names = ctx.skills.map((s) => s.name);
      expect(names.filter((n) => n === `relay-skill-${provider}`)).toHaveLength(1);

      // Reused: the next run on the same session opens nothing.
      await send(threadId, "second", 2);
      expect(sessions()).toHaveLength(1);

      // A native file edited: "changes apply on the next run", and the next run reopens (resumes).
      write(join(h.projectDir, projectFile), "MARK-NATIVE-PROJECT edited\n");
      const changed = await h.query<AgentContext>("thread.agentContext", { threadId });
      expect(changed.layers.find((l) => l.id === native?.id)?.change).toBe("changed");
      await send(threadId, "third", 3);
      expect(sessions()).toHaveLength(2);
      expect(expectOnce(1)?.resumeId).toBeTruthy();

      // Reopened after an engine restart: the record is gone until the run that resumes.
      await h.engine.close();
      await h.boot();
      const cold = await h.query<AgentContext>("thread.agentContext", { threadId });
      expect(cold.session).toBeNull();
      await send(threadId, "fourth", 4);
      expect(sessions()).toHaveLength(3);
      expect(expectOnce(2)?.resumeId).toBe(sessions()[1]?.resumeId);
      const resumed = await h.query<AgentContext>("thread.agentContext", { threadId });
      expect(resumed.session).toMatchObject({ live: true, resumed: true });
    });
  }

  it("a skill turned off for the project leaves the index and shows as a change", async () => {
    h = await FeatureHarness.start({ agentTools });
    relaySetup();
    const projectId = await h.project();
    const { threadId } = await h.thread(projectId, "codex", "first");
    await settled(threadId, 1);

    await h.ok("projectConfig.setPersonal", {
      projectId,
      layer: { skills: { disabled: ["relay-skill-codex"] } },
      expectedRev: 0,
    });
    const ctx = await h.query<AgentContext>("thread.agentContext", { threadId });
    const s = ctx.skills.find((x) => x.name === "relay-skill-codex");
    // The switch shows the new setting; how the session saw the skill is unchanged until it reopens.
    expect(s).toMatchObject({ disabled: true, visibility: "injected", change: "changed" });
    expect(ctx.layers.find((l) => l.kind === "skillsIndex")?.change).toBe("removed");
    expect(ctx.layers.find((l) => l.kind === "skillPolicy")?.change).toBe("added");

    await send(threadId, "second", 2);
    const after = await h.query<AgentContext>("thread.agentContext", { threadId });
    expect(after.skills.find((x) => x.name === "relay-skill-codex")).toMatchObject({
      disabled: true,
      visibility: "hidden",
      change: "same",
    });
    const text = (h.opened.at(-1)?.options.instructions ?? []).join("\n");
    expect(text).toContain("Don't use these skills in this project: relay-skill-codex.");
    expect(count(text, "relay-skill-codex")).toBe(1);
  });
});
