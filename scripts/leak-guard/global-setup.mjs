// The leak guard, once per test run (see setup.mjs for what it does in each test file). On Windows
// it runs the helper that owns the Job Objects (guard.cs) and hands every test worker a pipe to it.
// A file that never gets to check for itself, because its worker died or a hook of its own threw, is
// checked here: when the worker begins its next file, or when the run is over. What it left running is
// ended too, and fails the run.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { lineClient } from "./lines.mjs";
import { readEnded, report } from "./report.mjs";

export default async function setup(project) {
  if (process.platform !== "win32") return;
  const source = fileURLToPath(new URL("guard.cs", import.meta.url)).replaceAll("'", "''");
  const helper = spawn(
    join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Add-Type -Path '${source}' -ReferencedAssemblies System.Management; [LeakGuard]::Serve()`,
    ],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  let errors = "";
  helper.stderr.on("data", (d) => {
    errors += d;
  });
  const exited = new Promise((done) => helper.once("close", done));
  const ask = lineClient(helper.stdout, helper.stdin, () => `the leak guard ended: ${errors}`);

  /** The file each job is at, until that file has checked. */
  const unchecked = new Map();
  const left = [];
  const checkFor = async (job) => {
    const file = unchecked.get(job);
    unchecked.delete(job);
    const ended = file ? readEnded(await ask("end", job)) : [];
    if (ended.length > 0) {
      left.push(report(`${relative(process.cwd(), file)} never finished, and left`, ended));
    }
  };
  const answer = async (verb, job, ...rest) => {
    if (verb === "done") unchecked.delete(job);
    else if (verb === "begin") {
      await checkFor(job);
      unchecked.set(job, decodeURIComponent(rest[0]));
    } else return ask(verb, job, ...rest);
    return "";
  };
  const server = createServer((socket) => {
    socket.on("error", () => {});
    createInterface({ input: socket }).on("line", async (line) => {
      const [id, ...request] = line.split(" ");
      const reply = await answer(...request).then(
        (r) => `ok ${r}`,
        (e) => `error ${e.message}`,
      );
      socket.write(`${id} ${reply}\n`);
    });
  });
  const pipe = `\\\\.\\pipe\\mythra-leak-guard-${randomUUID()}`;
  await new Promise((done) => server.listen(pipe, done));
  project.provide("leakGuard", pipe);

  return async () => {
    for (const job of [...unchecked.keys()]) await checkFor(job);
    server.close();
    helper.stdin.end();
    await exited;
    if (left.length > 0) throw new Error(left.join("\n"));
  };
}
