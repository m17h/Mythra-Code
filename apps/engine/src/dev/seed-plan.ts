// The UI dev harness's plan scene (M5): a project that holds this repo's own PLAN.md, with items sent
// to agents and stopped at every place the board draws. One landed and was ticked with it; one landed
// and its text was edited since, so ticking it asks first; one is ready to review, one waits on an
// approval and one is running. The items are the plan's first open ones, whatever those are by now.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PlanBoard } from "@mythra/protocol";
import type { FakeTurn } from "@mythra/provider-kit";
import { ROUTER_TURN, UPGRADE_TURN } from "./scripts.ts";
import { ask, askFirst, editTurn, finish, land, ok, poll, run, type Scene } from "./seed-kit.ts";

type Item = PlanBoard["items"][number];

const PLAN = "docs/rebuild/PLAN.md";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** The project's files, for the seeder to commit and add. */
export function planFiles(): Record<string, string> {
  return {
    [PLAN]: readFileSync(join(REPO, PLAN), "utf8"),
    "README.md": "# mythra-code\n\nA desktop app for running coding agents.\n",
    "docs/releasing.md": [
      "# Release checklist",
      "",
      "- [x] Freeze the changelog",
      "- [ ] Build and sign the installers",
      "- [ ] Publish the release notes",
      "",
    ].join("\n"),
  };
}

export async function seedPlan(s: Scene): Promise<void> {
  const board = await ask<PlanBoard>(s.e, "plan.read", { projectId: s.projectId, path: PLAN });
  // Whole items that need no decision: ticking one with open sub-items would ask first.
  const items = board.items.filter(
    (item, at) =>
      !item.checked &&
      item.parent === null &&
      item.tags.length === 0 &&
      !board.items.some((other) => other.parent === at),
  );
  const [ticked, edited, review, asks, runs] = items;
  if (!ticked || !edited || !review || !asks || !runs)
    return s.log("seed: the plan has no work left");
  const does = ({ key }: Item) => `Write the notes for ${key}`;
  const notes = ({ key }: Item) => ({ [`docs/notes/${key}.md`]: `# ${key}\n\nHow it works.\n` });

  const first = notes(ticked);
  const done = await send(s, "claude", ticked, editTurn(does(ticked), first));
  await finish(s, done, does(ticked), first);
  await land(s, done, "merge", true);

  const second = notes(edited);
  const open = await send(s, "codex", edited, editTurn(does(edited), second));
  await finish(s, open, does(edited), second);
  await land(s, open, "merge");
  // The user rewords the item after its work landed. Git may have given the file CRLF line endings.
  const file = join(s.dir, PLAN);
  const text = readFileSync(file, "utf8");
  const line = text.split(/\r?\n/)[edited.line - 1] ?? "";
  writeFileSync(
    file,
    text.replace(line, () => `${line} Say so in the Receipt.`),
  );
  run(s.dir, ["commit", "-q", "-m", "Reword a plan item", "--", PLAN]);

  const third = notes(review);
  const ready = await send(s, "claude", review, editTurn(does(review), third));
  await finish(s, ready, does(review), third, false);

  const waiting = await send(s, "codex", asks, UPGRADE_TURN);
  await poll(s.e, waiting, (t) => t.requests.find((r) => r.state === "open"));
  await send(s, "claude", runs, ROUTER_TURN);
}

/** One item to one agent, whose session plays `turn`. */
async function send(
  s: Scene,
  provider: "codex" | "claude",
  item: Item,
  turn: FakeTurn,
): Promise<string> {
  const { key } = item;
  // The plan may say something else since the board was read: send what it says now.
  const now = await ask<PlanBoard>(s.e, "plan.read", { projectId: s.projectId, path: PLAN });
  const digest = now.items.find((i) => i.key === key)?.digest ?? item.digest;
  const opened = s.slots[provider].slot.next({ turns: [turn] });
  const { started } = await ok<{ started: { threadId: string }[] }>(s.e, "plan.dispatch", {
    projectId: s.projectId,
    path: PLAN,
    items: [{ key, digest }],
    binding: askFirst(s, provider),
  });
  await opened;
  s.log(`seeded: ${key} sent to an agent`);
  return started[0]?.threadId ?? "";
}
