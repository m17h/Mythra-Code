// The UI dev harness's scenes for what Git gets in the way of, in a project of their own: a turn that
// changed a repository inside the project (its Receipt says Undo can't restore that), then one whose
// snapshots failed (the thread says so), and a Land that stopped on a lock a dead Git command left
// (Remove lock takes it away, and Land goes on), and a Keep whose index such a lock blocked (Remove lock,
// then Finish Keep). First, a turn that left a merge unfinished: undoing it cancels the merge too.
import { mkdirSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { askFirst, editTurn, finish, land, ok, poll, run, type Scene, snap } from "./seed-kit.ts";

export const ORBIT_FILES = {
  "README.md": "# Orbit\n\nMission planning.\n",
  "src/launch.ts": "export const window = { opens: 14, closes: 16 };\n",
};

export async function seedGit(s: Scene): Promise<void> {
  await seedUnfinishedMerge(s);
  const icons = join(s.dir, "vendor/icons");
  mkdirSync(icons, { recursive: true });
  writeFileSync(join(icons, "moon.svg"), "<svg/>\n");
  run(icons, ["init", "-q", "-b", "main"]);

  const turns = [
    ["Show the launch window", { "src/launch.ts": "export const window = { opens: 13 };\n" }],
    ["Round the hours", { "src/launch.ts": "export const window = { opens: 12 };\n" }],
  ] as const;
  const title = "Show the launch window";
  const { slot } = s.slots.claude;
  const opened = slot.next({ turns: turns.map(([t, files]) => editTurn(t, files)) });
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title,
    binding: askFirst(s, "claude"),
    checkout: { kind: "projectFolder" },
    message: { text: `${title}, and update the moon icon.` },
  });
  await opened;
  const files = { ...turns[0][1], "vendor/icons/moon.svg": '<svg viewBox="0 0 16 16"/>\n' };
  await finish(s, threadId, title, files, false);

  // Git can't work here for as long as its folder has another name.
  const [dotGit, away] = [join(s.dir, ".git"), join(s.dir, ".git-away")];
  renameSync(dotGit, away);
  try {
    await ok(s.e, "turn.send", { threadId, input: { text: "Round the hours too." } });
    const asked = await poll(s.e, threadId, (t) => t.requests.find((r) => r.state === "open"));
    writeFileSync(join(s.dir, "src/launch.ts"), turns[1][1]["src/launch.ts"]);
    const allow = asked.options.find((o) => o.kind === "allow")?.id ?? "allow";
    const answer = { kind: "approval", optionId: allow };
    await ok(s.e, "request.answer", { requestId: asked.id, answer }, asked.rev);
    await poll(s.e, threadId, (t) => t.turns.filter((x) => x.status === "completed")[1]);
  } finally {
    renameSync(away, dotGit);
  }
  s.log(`seeded: a turn without snapshots /projects/${s.projectId}/threads/${threadId}`);

  const change = { "README.md": "# Orbit\n\nMission planning for small teams.\n" };
  const name = "Say who Orbit is for";
  const next = s.slots.codex.slot.next({ turns: [editTurn(name, change)] });
  const attempt = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title: name,
    binding: askFirst(s, "codex"),
    checkout: { kind: "newWorktree" },
    message: { text: `${name} in the README.` },
  });
  await next;
  await finish(s, attempt.threadId, name, change);
  await seedBlockedKeep(s);
  deadLock(join(dotGit, "index.lock"));
  await land(s, attempt.threadId, "merge");
  const { land: stopped } = (await snap(s.e, attempt.threadId)).thread;
  s.log(`seeded: Land stopped on ${stopped?.lock ?? "nothing"}`);
}

async function seedUnfinishedMerge(s: Scene): Promise<void> {
  const write = (name: string, text: string) => writeFileSync(join(s.dir, name), text);
  // `run` skips Git's system settings and the engine doesn't: line endings must be the same for both.
  run(s.dir, ["config", "core.autocrlf", "false"]);
  run(s.dir, ["checkout", "-q", "-b", "launch-hours"]);
  write("README.md", "# Orbit\n\nMission planning, launch hours included.\n");
  write("src/hours.ts", "export const hours = [14, 15, 16];\n");
  run(s.dir, ["add", "."]);
  run(s.dir, ["commit", "-q", "-m", "Add the launch hours"]);
  run(s.dir, ["checkout", "-q", "main"]);
  write("README.md", "# Orbit\n\nMission planning, from idea to launch.\n");
  run(s.dir, ["commit", "-q", "-am", "Say what Orbit covers"]);

  const title = "Bring in the launch hours";
  const next = s.slots.claude.slot.next({ turns: [editTurn(title, { "README.md": "" })] });
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title,
    binding: askFirst(s, "claude"),
    checkout: { kind: "newWorktree" },
    message: { text: `${title}.` },
  });
  await next;
  await poll(s.e, threadId, (t) => t.requests.find((r) => r.state === "open"));
  const dir = (await snap(s.e, threadId)).checkout?.path ?? "";
  try {
    run(dir, ["merge", "launch-hours"]);
  } catch (err) {
    // The README's conflict, which the agent leaves as it is.
    if (!run(dir, ["ls-files", "-u"])) throw err;
  }
  await finish(s, threadId, title, {}, false);
  s.log(`seeded: an unfinished merge /projects/${s.projectId}/threads/${threadId}`);
}

/** A lock as a Git command that was stopped long ago leaves it. */
function deadLock(lock: string): void {
  writeFileSync(lock, "");
  utimesSync(lock, new Date(0), new Date(0));
}

async function seedBlockedKeep(s: Scene): Promise<void> {
  const title = "Close the window at dusk";
  const change = { "src/launch.ts": "export const window = { opens: 14, closes: 18 };\n" };
  const next = s.slots.codex.slot.next({ turns: [editTurn(title, change)] });
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title,
    binding: askFirst(s, "codex"),
    checkout: { kind: "newWorktree" },
    message: { text: `${title}.` },
  });
  await next;
  await finish(s, threadId, title, change, false);
  const { checkout, latestReceipt, thread } = await snap(s.e, threadId);
  const lock = ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"];
  deadLock(run(checkout?.path ?? "", lock).trim());
  const args = { threadId, receiptId: latestReceipt?.id, message: title };
  await ok(s.e, "attempt.keep", args, thread.rev);
  s.log(`seeded: a blocked Keep /projects/${s.projectId}/threads/${threadId}/receipt`);
}
