// A stand-in for the desktop app in the kill tests (M1.9): it starts the engine as the shell does
// (bootstrap.rs: `mythra-spawn --detach -- node <engine>`, so the engine outlives it), opens a
// window on it, sends a message, waits for the agent's approval, says so on stdout as one line of
// JSON, and then stays open until the test kills it.
//
//   MYTHRA_HOME=<home> MYTHRA_SPAWN=<helper> MYTHRA_FAKE_SCRIPTS=<json> node fake-shell.ts <project>
import { execFileSync } from "node:child_process";
import { connectClient, FAKE_MAIN } from "./engine-process.ts";

/** What the app was doing when it says it's ready to be killed. */
export interface Window {
  enginePid: number;
  threadId: string;
  turnId: string;
}

const { MYTHRA_HOME: home = "", MYTHRA_SPAWN: helper = "" } = process.env;
const path = process.argv[2] ?? "";

const engine = [process.execPath, "--disable-warning=ExperimentalWarning", FAKE_MAIN];
const started = execFileSync(helper, ["--detach", "--", ...engine], {
  encoding: "utf8",
  windowsHide: true,
});

const window = connectClient(home);
const { projectId } = (await window.call("project.add", { path })).result as { projectId: string };
const thread = (
  await window.call("thread.create", {
    projectId,
    binding: { provider: "codex", model: "fake-model", permissionMode: "ask" },
    checkout: { kind: "projectFolder" },
    message: { text: "go" },
  })
).result as { threadId: string; turnId: string };
window.subscribe("thread", { threadId: thread.threadId });
const unsubscribe = window.store.subscribe(() => {
  const requests = [...window.store.getSnapshot().entities.request.values()];
  if (!requests.some((r) => r.state === "open")) return;
  unsubscribe();
  const ready: Window = { enginePid: Number(started.split(" ")[0]), ...thread };
  process.stdout.write(`${JSON.stringify(ready)}\n`);
});
