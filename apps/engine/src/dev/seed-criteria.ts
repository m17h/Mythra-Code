// The UI dev harness's Done when (M4.1, M4.2): one attempt with a criterion in each state (its check
// passed; signed off; failed and accepted; signed off before you edited it; not proven), and one
// whose files changed after its Receipt, so nothing found before then counts. The checks are real:
// two small Node scripts the attempt adds.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Criterion, Task } from "@mythra/protocol";
import type { FakeStep } from "@mythra/provider-kit";
import { ask, askFirst, editTurn, finish, ok, poll, type Scene, type Slots } from "./seed-kit.ts";

const TEST = "node scripts/theme-test.mjs";
const LINT = "node scripts/lint.mjs";
const SCRIPTS = {
  "scripts/theme-test.mjs":
    'console.log("ok 1 - keeps the choice after a reload");\nconsole.log("ok 2 - follows the system when unset");\n',
  "scripts/lint.mjs":
    "console.error(\"src/theme.ts:3:12  prefer-const  'mode' is never reassigned\");\nprocess.exit(1);\n",
};
const step = (id: string, cmd: string, output: string, exitCode: number): FakeStep[] => [
  { op: "toolStart", id, kind: "command", title: cmd, cmd },
  { op: "toolOutput", id, output },
  { op: "toolEnd", id, status: exitCode ? "failed" : "done", exitCode },
];

export async function seedCriteria(s: Scene): Promise<void> {
  const threadId = await attempt(s, {
    provider: "claude",
    title: "Remember the chosen theme",
    message:
      "Remember the theme someone picks. It should still be there after a reload, in every open tab, and Settings has to work with the keyboard alone.",
    files: {
      ...SCRIPTS,
      "src/theme.ts":
        'export type Mode = "light" | "dark" | "system";\n\nexport let mode: Mode = read();\n\nfunction read(): Mode {\n  return (localStorage.getItem("theme") as Mode | null) ?? "system";\n}\n',
    },
    steps: [
      ...step("t1", TEST, "ok 1 - keeps the choice after a reload\n", 0),
      ...step("t2", LINT, "src/theme.ts:3:12  prefer-const\n", 1),
      {
        op: "text",
        text: "The choice now lives in `localStorage` and is read before the first paint, so a reload doesn't flash the wrong theme.\n\n- A `storage` event keeps every open tab on the same theme.\n- With nothing stored, it follows the system.\n\nThe linter still wants `const` for `mode`; that rule goes away with the next config update, so I left it.",
      },
    ],
  });
  const w = await workLog(s, threadId);
  const test = await pin(s, threadId, { kind: "command", text: TEST, sourceItemId: w.message });
  const tabs = await pin(s, threadId, {
    kind: "statement",
    text: "Every open tab changes with it",
    sourceItemId: w.message,
  });
  const reload = await pin(s, threadId, {
    kind: "statement",
    text: "The choice survives a restart",
    sourceItemId: w.message,
  });
  await pin(s, threadId, {
    kind: "manual",
    text: "Change it in Settings with only the keyboard",
    sourceItemId: w.message,
  });
  const lint = await pin(s, threadId, { kind: "command", text: LINT, sourceItemId: w.lint });
  await runChecks(s, threadId, [test, lint]);
  await signOff(s, threadId, tabs);
  await signOff(s, threadId, reload);
  await ok(
    s.e,
    "criteria.edit",
    { criterionId: reload.id, text: "The choice survives a reload and a restart" },
    reload.rev,
  );
  await ok(
    s.e,
    "criteria.override",
    {
      criterionId: lint.id,
      threadId,
      tree: await liveTree(s, threadId),
      reason: "that rule goes away with the next config update",
    },
    lint.rev,
  );
  s.log(`seeded: Done when, each state /projects/${s.projectId}/threads/${threadId}`);

  const old = await attempt(s, {
    provider: "codex",
    title: "Follow the system theme",
    files: { ...SCRIPTS, "src/system.ts": "export const system = matchMedia;\n" },
  });
  const at = (await workLog(s, old)).message;
  const again = await pin(s, old, { kind: "command", text: TEST, sourceItemId: at });
  const flash = await pin(s, old, {
    kind: "statement",
    text: "No flash of the wrong theme on load",
    sourceItemId: at,
  });
  await runChecks(s, old, [again]);
  await signOff(s, old, flash);
  const dir = (await thread(s, old)).checkout?.path ?? "";
  writeFileSync(join(dir, "src/system.ts"), "export const system = () => matchMedia;\n");
  s.log(`seeded: Done when, files changed /projects/${s.projectId}/threads/${old}`);
}

/** An attempt whose agent edits `files` and then does `steps`, ready to review. */
async function attempt(
  s: Scene,
  o: {
    provider: keyof Slots;
    title: string;
    message?: string;
    files: Record<string, string>;
    steps?: FakeStep[];
  },
): Promise<string> {
  const edit = editTurn(o.title, o.files);
  const steps = o.steps ? [...edit.steps.slice(0, 1), ...o.steps] : edit.steps;
  const opened = s.slots[o.provider].slot.next({ turns: [{ ...edit, steps }] });
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title: o.title,
    binding: askFirst(s, o.provider),
    checkout: { kind: "newWorktree" },
    message: { text: o.message ?? `${o.title}. Keep the change small.` },
  });
  await opened;
  await finish(s, threadId, o.title, o.files, false);
  return threadId;
}

const thread = (s: Scene, threadId: string) => poll(s.e, threadId, (t) => t);

/** The message that started the thread, and its failed command. */
async function workLog(s: Scene, threadId: string) {
  const { items } = await thread(s, threadId);
  const message = items.find((i) => i.type === "user")?.id ?? "";
  const lint = items.find((i) => i.type === "tool" && i.command?.cmd === LINT)?.id ?? message;
  return { message, lint };
}

async function pin(s: Scene, threadId: string, draft: object): Promise<Criterion> {
  const { taskId } = (await thread(s, threadId)).thread;
  const now = async () =>
    (await s.e.snapshot("task", { taskId })).snapshot as { task: Task; criteria: Criterion[] };
  const { rev } = (await now()).task;
  const args = { taskId, ...draft };
  const { criterionId } = await ok<{ criterionId: string }>(s.e, "criteria.pin", args, rev);
  return (await now()).criteria.find((c) => c.id === criterionId) as Criterion;
}

async function runChecks(s: Scene, threadId: string, criteria: Criterion[]): Promise<void> {
  const checkIds = criteria.flatMap((c) => c.checkId ?? []);
  await ok(s.e, "checks.run", { threadId, checkIds });
  const ended = new Set(["passed", "failed", "errored", "timedOut"]);
  await poll(s.e, threadId, (t) =>
    checkIds.every((id) => t.checkRuns.some((r) => r.checkId === id && ended.has(r.status))),
  );
}

async function signOff(s: Scene, threadId: string, c: Criterion): Promise<void> {
  const tree = await liveTree(s, threadId);
  await ok(s.e, "criteria.signOff", { criterionId: c.id, threadId, tree }, c.rev);
}

async function liveTree(s: Scene, threadId: string): Promise<string> {
  return (await ask<{ tree: string }>(s.e, "checkout.liveTree", { threadId })).tree;
}
