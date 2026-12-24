// `pnpm dev:ui --agents`: threads whose agents have sub-agents at work, for looking at how the
// conversation shows them (decisions/0022, I4): two, five and twelve, and "Get the site ready for launch",
// where the first message sent from the window starts seven that come in and finish one after another.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FakeStep, FakeTurn, McpServerConfig } from "@mythra/provider-kit";
import { ok, poll, type Scene, type Slots, snap } from "./seed-kit.ts";

type Server = McpServerConfig | null;
type Job = readonly [provider: keyof Slots, title: string, doing: string];

export interface AgentsScene extends Scene {
  thread(title: string, turns: FakeTurn[]): Promise<{ threadId: string; server: Server }>;
  delegate(server: Server, args: object): Promise<string>;
}

const HOUR = 3_600_000;

const JOBS: readonly Job[] = [
  ["claude", "Audit the open issues", "gh issue list --label 2.1"],
  ["codex", "Draft the release notes", "git log --oneline v2.0.0..HEAD"],
  ["claude", "Check the bundle size", "pnpm build && pnpm size"],
  ["codex", "Fix the flaky login test", "pnpm vitest run src/login.test.ts"],
  ["claude", "Update the migration guide", "pnpm docs:build"],
  ["claude", "Find unused exports", "pnpm knip"],
  ["codex", "Review the theme tokens", "pnpm vitest run src/theme.test.ts"],
  ["claude", "Test the header on small screens", "pnpm playwright test header"],
  ["codex", "Check the colour contrast", "pnpm axe src/components"],
  ["claude", "Look for slow queries", "pnpm bench"],
  ["codex", "Translate the new strings", "pnpm i18n:extract"],
  ["claude", "Compare with the last release", "git diff --stat v2.0.0"],
];

const command = (n: number, cmd: string): FakeStep => ({
  ...{ op: "toolStart", id: `c${n}`, kind: "command", title: cmd, cmd },
});
const close = (n: number): FakeStep => ({
  ...{ op: "toolEnd", id: `c${n}`, status: "done", exitCode: 0 },
});
const say = (text: string): FakeStep => ({ op: "text", text });
const wait = (ms: number): FakeStep => ({ op: "sleep", ms });
const end: FakeStep = { op: "end", status: "completed" };

/** Works until the harness stops. */
const working = (cmd: string): FakeTurn => ({
  steps: [say("On it."), command(1, cmd), wait(6 * HOUR), end],
});
const finishing = (cmd: string, ms: number): FakeTurn => ({
  steps: [wait(ms / 3), command(1, cmd), wait((2 * ms) / 3), close(1), say("All good."), end],
});

export async function seedAgents(s: AgentsScene): Promise<void> {
  // Twelve at once is more than a project starts with.
  const layer = { subagents: { maxActiveChildren: 16, maxLaunchesPerRun: 50 } };
  await ok(s.e, "projectConfig.setPersonal", { projectId: s.projectId, layer, expectedRev: 0 });

  const start = async (server: Server, [provider, title, cmd]: Job, turn: FakeTurn) => {
    const { slot, model } = s.slots[provider];
    const opened = slot.next({ turns: [turn] });
    await s.delegate(server, {
      ...{ task: `${title}. Report what you find.`, title, role: "general" },
      target: { providerId: provider, model },
      clientRequestId: `dev-ui-${cmd}`,
    });
    await opened;
  };
  /** Holds its turn open until the agents it starts are there. */
  const gate = (name: string) => {
    const file = join(s.dir, "..", `${name}.hold`);
    writeFileSync(file, "");
    return { step: { op: "hold", file } as FakeStep, open: () => rmSync(file, { force: true }) };
  };

  for (const [count, title] of [
    [2, "Fix what blocks 2.1"],
    [5, "Plan the 2.1 release"],
    [12, "Sweep the codebase before 2.1"],
  ] as const) {
    const held = gate(`agents-${count}`);
    const split = say(`I'll split this across ${count} agents and put the results together.`);
    const { threadId, server } = await s.thread(title, [{ steps: [split, held.step, end] }]);
    for (const job of JOBS.slice(0, count)) await start(server, job, working(job[2]));
    held.open();
    await poll(s.e, threadId, (t) => t.turns[0]?.status === "completed");
  }

  const held = gate("agents-live");
  const live = await s.thread("Get the site ready for launch", [
    { steps: [say(PLAN), end] },
    { steps: [say("Starting them now."), held.step, end] },
    ...Array.from({ length: 7 }, () => ({ steps: [say("One more is back."), end] })),
  ]);
  void (async () => {
    while ((await snap(s.e, live.threadId)).turns.length < 2) await pause(250);
    await pause(1_200);
    for (const [n, job] of JOBS.slice(0, 7).entries()) {
      await start(live.server, job, finishing(job[2], 6_000 + n * 1_400));
      await pause(n < 3 ? 900 : 350);
    }
    // Their results come to its agent once the last is back.
    await pause(16_000);
    held.open();
  })().catch((err: Error) => s.log(`seed: the live agents stopped: ${err.message}`));
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PLAN = [
  "Here's what is left before the site can go live:",
  "",
  "1. **Issues.** Four are still open on the 2.1 label, and two of them block the release.",
  "2. **Notes.** Nothing is written yet. The merged changes since 2.0 cover themes, rate limits and sign-in.",
  "3. **Size.** The bundle is close to its limit, so it needs measuring after each change.",
  "4. **Tests.** The login test still fails about one run in ten.",
  "5. **Guide.** The migration guide stops before the theme tokens were renamed.",
  "6. **Exports.** Some modules export things nobody imports.",
  "7. **Tokens.** The new theme tokens need a second look in dark mode.",
  "",
  "Each of these can be done on its own, so I can start an agent for each and put the results together.",
  "",
  "Say the word and I'll start.",
].join("\n");
