// Plans (PLAN M5) through `dispatch`, with the fake provider and temp Git repositories. Each test
// guards a rule the items name: every item of a batch works alone, in its own worktree, and is sent
// once however often the button is clicked; an item is ticked only after its work landed, with the
// change that was shown and nothing else; while there's something to decide, or an agent works in the
// folder, nothing is written.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CommandName,
  LandPreview,
  PlanBoard,
  PlanTickPreview,
  SnapshotOf,
  ThreadSnapshot,
} from "@mythra/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FeatureHarness, type HarnessOptions, until } from "./test-harness.ts";

const PLAN = `# Plan

## M1 · Notes

Deliverable: the notes say what we decided.

- [ ] M1.1 [P] Write the summary; keep it short
- [ ] M1.2 [P] Write the details
  - [ ] with an example
- [x] M1.3 Pick a format

## Later

- [ ] M2.1 Print them
`;

let h: FeatureHarness;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();

const planFile = () => join(h.projectDir, "PLAN.md");
const planNow = () => readFileSync(planFile(), "utf8");

/** Writes the plan in the project folder and commits it on main. */
function commitPlan(text: string, message: string): string {
  writeFileSync(planFile(), text);
  git(h.projectDir, "add", "PLAN.md");
  git(h.projectDir, "commit", "-q", "-m", message);
  return git(h.projectDir, "rev-parse", "main");
}

/** A project with a plan, and agents whose one turn waits for an approval while the test works. */
async function start(o: HarnessOptions = {}): Promise<string> {
  const steps = [
    { op: "approval" as const, id: "a1", title: "Edit files?" },
    { op: "text" as const, text: "done" },
  ];
  const files = { "PLAN.md": PLAN };
  h = await FeatureHarness.start({ git: true, files, claude: { turns: [{ steps }] }, ...o });
  return h.project();
}

const snap = async (threadId: string) =>
  (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;

const readBoard = (projectId: string) =>
  h.query<PlanBoard>("plan.read", { projectId, path: "PLAN.md" });

type Reply = Awaited<ReturnType<FeatureHarness["dispatch"]>>;
interface Sent {
  started: { key: string; taskId: string; threadId: string }[];
  refused: { key: string; reason: string }[];
}

/** Sends items as `board` showed them. */
const send = (projectId: string, board: PlanBoard, keys: string[]): Promise<Reply> =>
  h.dispatch("plan.dispatch", {
    projectId,
    path: board.path,
    items: board.items
      .filter((i) => keys.includes(i.key))
      .map(({ key, digest }) => ({ key, digest })),
    binding: { provider: "claude", model: "fake-model", permissionMode: "ask" },
  });

const sentBy = (r: Reply): Sent => {
  if (!r.ok) throw new Error(r.error.message);
  return (r.result as { result: Sent }).result;
};

/** How a command was refused: its code and what it said. */
async function refusal(method: CommandName, args: unknown): Promise<string> {
  const r = await h.dispatch(method, args);
  return r.ok ? "accepted" : `${(r.error.data as { code: string }).code}: ${r.error.message}`;
}

/** The folder of a thread whose agent is at work in it. */
async function atWork(threadId: string) {
  const request = await until(async () =>
    (await snap(threadId)).requests.find((r) => r.state === "open"),
  );
  const checkout = (await snap(threadId)).checkout;
  if (!checkout) throw new Error("no checkout");
  return { request, dir: checkout.path, branch: checkout.branch ?? "", kind: checkout.kind };
}

/** Sends one item, has its agent write `file`, keeps that and merges it into main. */
async function landItem(projectId: string, key: string, file: string, tickPlan: boolean) {
  const sent = sentBy(await send(projectId, await readBoard(projectId), [key]));
  const { taskId, threadId } = sent.started[0] as Sent["started"][number];
  const { request, dir } = await atWork(threadId);
  writeFileSync(join(dir, file), "written by the agent\n");
  const answer = { kind: "approval", optionId: "allow" };
  await h.ok("request.answer", { requestId: request.id, answer }, { expectRev: request.rev });
  const receipt = await until(async () => (await snap(threadId)).latestReceipt);
  const rev = async () => ({ expectRev: (await snap(threadId)).thread.rev });
  const keep = { threadId, receiptId: receipt.id, message: "Write it" };
  await h.ok("attempt.keep", keep, await rev());
  return {
    taskId,
    threadId,
    land: async () => {
      const p = await h.query<LandPreview>("land.preview", { threadId });
      const args = { threadId, mode: "merge", target: "main", previewId: p.previewId, tickPlan };
      await h.ok("land.start", args, await rev());
      const land = await until(async () => {
        const l = (await snap(threadId)).thread.land;
        return l && l.state !== "checking" && l.state !== "landing" ? l : null;
      });
      expect(land.state).toBe("landed");
      return { preview: p, commit: land.commit ?? "" };
    },
  };
}

/** M1.1 landed without its tick, which is still to come. */
async function landed(projectId: string) {
  const item = await landItem(projectId, "M1.1", "summary.md", false);
  await item.land();
  expect((await readBoard(projectId)).links).toMatchObject([{ item: "M1.1", state: "landed" }]);
  return item;
}

/** Nothing was written: main is where the test left it, with the box open. */
function unticked(main: string) {
  expect(git(h.projectDir, "rev-parse", "main")).toBe(main);
  expect(git(h.projectDir, "show", "main:PLAN.md")).not.toContain("- [x] M1.1");
}

const tickPreview = (taskId: string) => h.query<PlanTickPreview>("plan.tickPreview", { taskId });

const notices = async (threadId: string) =>
  (await snap(threadId)).items.flatMap((i) => (i.type === "notice" ? [i.text] : []));

const taskOf = async (taskId: string) =>
  (await h.engine.snapshot("task", { taskId })).snapshot as SnapshotOf<"task">;

describe("Plans", () => {
  afterEach(async () => {
    await h?.close();
  });

  it("sends a batch: each item alone in its own worktree from one commit, and once for a double click", async () => {
    const seeded = new Map<string, string[]>();
    const seed = async (o: { taskId: string; statements: readonly string[] }) => {
      seeded.set(o.taskId, [...o.statements]);
    };
    const projectId = await start({ criteria: { seed } });
    const base = git(h.projectDir, "rev-parse", "main");
    const board = await readBoard(projectId);
    const part = board.items.find((i) => i.parent !== null)?.key ?? "";
    const all = board.items.map((i) => i.key);

    // Two windows send the same items at the same moment.
    const clicks = await Promise.all([send(projectId, board, all), send(projectId, board, all)]);
    expect(clicks.filter((r) => r.ok)).toHaveLength(1);
    const { started, refused } = sentBy(clicks.find((r) => r.ok) as Reply);
    expect(started.map((s) => s.key)).toEqual(["M1.1", "M1.2", "M2.1"]);
    expect(refused).toEqual([
      { key: part, reason: "“with an example”: It's part of M1.2, which is being sent whole." },
      { key: "M1.3", reason: "M1.3: It's ticked already." },
    ]);

    const work = await Promise.all(
      started.map(async (s) => ({ ...s, ...(await atWork(s.threadId)) })),
    );
    expect(new Set(work.map((w) => w.dir)).size).toBe(3);
    expect(new Set(work.map((w) => w.branch)).size).toBe(3);
    expect(work.map((w) => w.kind)).toEqual(["worktree", "worktree", "worktree"]);
    // Each agent runs in its item's folder, and what one writes no other has.
    expect(h.opened.map((o) => o.options.cwd).sort()).toEqual(work.map((w) => w.dir).sort());
    for (const w of work) writeFileSync(join(w.dir, "out.txt"), w.key);
    for (const w of work) {
      expect(git(w.dir, "rev-parse", "HEAD")).toBe(base);
      expect(readFileSync(join(w.dir, "out.txt"), "utf8")).toBe(w.key);
      const said = (await snap(w.threadId)).items.flatMap((i) =>
        i.type === "user" ? [i.text] : [],
      );
      expect(said).toHaveLength(1);
      expect(started.filter((s) => said[0]?.includes(`\n\n${s.key} `))).toEqual([
        expect.objectContaining({ key: w.key }),
      ]);
    }
    expect(git(h.projectDir, "status", "--porcelain")).toBe("");
    expect(existsSync(join(h.projectDir, "out.txt"))).toBe(false);
    expect(started.map((s) => seeded.get(s.taskId))).toEqual([
      ["Write the summary", "Keep it short"],
      ["With an example"],
      ["Print them"],
    ]);

    // What the board showed before the plan changed isn't sent, nor is what an agent has.
    commitPlan(`${PLAN}- [ ] M2.2 Bind them\n`, "one more");
    const seen = await readBoard(projectId);
    commitPlan(`${PLAN}- [ ] M2.2 Bind them in leather\n`, "in leather");
    expect(await refusalOf(send(projectId, seen, ["M1.1", "M2.2"]))).toBe(
      "INVALID_STATE: Nothing was sent. M1.1: An agent has it already. M2.2: The plan says something else now. Look at it again, then send it.",
    );
    expect((await readBoard(projectId)).links.map((l) => [l.item, l.state]).sort()).toEqual([
      ["M1.1", "active"],
      ["M1.2", "active"],
      ["M2.1", "active"],
    ]);
  });

  it("ticks an item with Land, never before: one box, on main, once", async () => {
    const projectId = await start();
    // Another item's line changed on main meanwhile, and the user has unrelated work in the folder.
    const item = await landItem(projectId, "M1.1", "summary.md", true);
    // The engine's own seeder pinned what the item asks for (M4.1). A refused pin only leaves a log line.
    const asked = await until(async () => {
      const { criteria } = await taskOf(item.taskId);
      return criteria.length > 1 ? criteria.map((c) => c.text) : null;
    });
    expect(asked).toEqual(["Write the summary", "Keep it short"]);
    commitPlan(PLAN.replace("Print them", "Print them all"), "all of them");
    writeFileSync(join(h.projectDir, "notes.txt"), "not committed\n");
    const before = planNow();

    const early = await tickPreview(item.taskId);
    expect(early).toMatchObject({ state: "blocked", branch: null, patch: null });
    const args = { taskId: item.taskId, previewId: early.previewId, accept: true };
    expect(await refusal("plan.tick", args)).toBe(
      "INVALID_STATE: Nothing for this item has landed yet.",
    );
    expect(planNow()).toBe(before);

    const { preview, commit } = await item.land();
    expect(preview.planTick).toMatchObject({ state: "ready", branch: "main", reasons: [] });
    const after = before.replace("- [ ] M1.1", "- [x] M1.1");
    expect(git(h.projectDir, "show", "main:PLAN.md")).toBe(after.trim());
    expect(planNow()).toBe(after);
    expect(git(h.projectDir, "rev-parse", "main^")).toBe(commit);
    expect(git(h.projectDir, "show", "--format=%s", "--name-only", "main").split(/\n+/)).toEqual([
      "Tick M1.1 in PLAN.md",
      "PLAN.md",
    ]);
    // The folder followed, with the user's own edit still in it.
    expect(git(h.projectDir, "status", "--porcelain")).toBe("M notes.txt");
    const tick = git(h.projectDir, "rev-parse", "main");
    const { planItem } = (await taskOf(item.taskId)).task;
    expect(planItem?.settled).toMatchObject({ as: "ticked", commit: tick });
    const [link] = (await readBoard(projectId)).links;
    expect(link).toMatchObject({ item: "M1.1", state: "done", taskId: item.taskId });
    expect((await tickPreview(item.taskId)).state).toBe("ticked");
  });
});

// Both tests start from the same landed item, and the first leaves it as it was: having an agent do
// an item, keeping it and landing it is most of what either would take.
describe("an item that landed without its tick", () => {
  let projectId: string;
  let item: Awaited<ReturnType<typeof landed>>;

  beforeAll(async () => {
    projectId = await start();
    item = await landed(projectId);
  });

  afterAll(async () => {
    await h?.close();
  });

  it("isn't ticked while the user edits the plan or an agent works in the folder", async () => {
    const { taskId } = item;
    const ready = await tickPreview(taskId);
    expect(ready.state).toBe("ready");
    const main = git(h.projectDir, "rev-parse", "main");

    // The user is editing the plan in the project folder.
    const editing = `${PLAN}- [ ] not committed\n`;
    writeFileSync(planFile(), editing);
    const dirty = await tickPreview(taskId);
    expect(dirty.state).toBe("blocked");
    const forced = { taskId, previewId: dirty.previewId, accept: true };
    expect(await refusal("plan.tick", forced)).toMatch(/uncommitted changes/);
    expect(planNow()).toBe(editing);
    unticked(main);

    // An agent works in the project folder: what was fine to tick a moment ago waits for it.
    writeFileSync(planFile(), PLAN);
    const { request } = await atWork((await h.thread(projectId, "claude", "Tidy up")).threadId);
    const early = { taskId, previewId: ready.previewId, accept: true };
    expect(await refusal("plan.tick", early)).toMatch(/^STALE_SOURCE/);
    const busy = { taskId, previewId: (await tickPreview(taskId)).previewId, accept: true };
    expect(await refusal("plan.tick", busy)).toMatch(/^INVALID_STATE: Something is running in/);
    unticked(main);
    const answer = { kind: "approval", optionId: "allow" };
    await h.ok("request.answer", { requestId: request.id, answer }, { expectRev: request.rev });
    // Once it's done, what was shown before counts again.
    const again = await until(async () => {
      const p = await tickPreview(taskId);
      return p.state === "ready" ? p : null;
    });
    expect(again.previewId).toBe(ready.previewId);
  });

  it("is ticked, if it changed since it was sent, only once that's decided, and once for a double click", async () => {
    const { taskId, threadId } = item;
    const asSent = await tickPreview(taskId);
    expect(asSent).toMatchObject({ state: "ready", reasons: [], was: null });

    // The item says something else now: the preview from before no longer counts.
    const reworded = PLAN.replace("Write the summary; keep it short", "Write a long summary");
    let main = commitPlan(reworded, "a longer one");
    expect(await refusal("plan.tick", { taskId, previewId: asSent.previewId })).toMatch(
      /^STALE_SOURCE/,
    );
    const changed = await tickPreview(taskId);
    expect(changed).toMatchObject({
      state: "decision",
      reasons: ["Its text changed since it was sent."],
      was: "Write the summary; keep it short",
      item: { key: "M1.1", text: "Write a long summary" },
    });
    expect(changed.patch).toContain("+- [x] M1.1 [P] Write a long summary\n");
    expect(await refusal("plan.tick", { taskId, previewId: changed.previewId })).toMatch(
      /^INVALID_STATE: Its text changed since it was sent\./,
    );
    unticked(main);

    // Two items could be it: one kept the ID, the other the words.
    main = commitPlan(
      reworded.replace("## Later\n", "## Later\n\n- [ ] M1.9 Write the summary; keep it short"),
      "renumbered",
    );
    const several = await tickPreview(taskId);
    expect(several).toMatchObject({ state: "choose", patch: null });
    expect(several.choices.map((c) => c.key).sort()).toEqual(["M1.1", "M1.9"]);
    const accept = { taskId, previewId: several.previewId, accept: true };
    expect(await refusal("plan.tick", accept)).toMatch(/^INVALID_STATE: Several items could be/);
    unticked(main);

    // Decided, and clicked twice: one commit.
    main = commitPlan(reworded, "back again");
    const decided = await tickPreview(taskId);
    expect(decided.previewId).toBe(changed.previewId);
    const tick = { taskId, previewId: decided.previewId, accept: true };
    const clicks = await Promise.all([
      h.dispatch("plan.tick", tick),
      h.dispatch("plan.tick", tick),
    ]);
    expect(clicks.filter((r) => r.ok)).toHaveLength(1);
    expect(planNow()).toBe(reworded.replace("- [ ] M1.1", "- [x] M1.1"));
    expect(git(h.projectDir, "rev-parse", "main^")).toBe(main);
    expect((await notices(threadId)).filter((n) => n.startsWith("Ticked M1.1"))).toHaveLength(1);
  });
});

async function refusalOf(reply: Promise<Reply>): Promise<string> {
  const r = await reply;
  return r.ok ? "accepted" : `${(r.error.data as { code: string }).code}: ${r.error.message}`;
}
