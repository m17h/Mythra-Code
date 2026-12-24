// A Mac app started from the Dock gets the system's bare environment: `/usr/bin:/bin:/usr/sbin:/sbin` and
// no language. Node, npm, Git LFS and the agents' programs are on the PATH that the user's login shell
// makes, so the engine asks that shell once. It can take seconds, so its answer is kept for the next
// start, which uses it at once and asks again beside the work.
// quirk: PLATFORM-005
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { Log } from "./log.ts";

/** How long the first start waits. The known folders still find most programs without an answer. */
const FIRST_WAIT_MS = 3_000;
/** A shell that hasn't answered by then waits for something, such as a question of its own. */
const GIVE_UP_MS = 15_000;
const MARK = "__MYTHRA_PATH__";

/** The login shell's entries first, in its order, then what else there was. */
export function mergePath(own: string, inherited: string | undefined): string {
  const all = [...own.split(":"), ...(inherited ?? "").split(":")];
  return [...new Set(all.filter((dir) => dir.startsWith("/")))].join(":");
}

/** The PATH `shell` has in a new terminal, or null when it doesn't say in time. */
export function askShell(shell: string, giveUpMs = GIVE_UP_MS): Promise<string | null> {
  return new Promise((done) => {
    // Interactive too: nvm, pyenv and others are set up in ~/.zshrc. In a session of its own, so that it
    // can't stop to ask for a terminal, and ends as a whole.
    const child = spawn(shell, ["-ilc", `printf '%s%s%s' ${MARK} "$PATH" ${MARK}`], {
      stdio: ["ignore", "pipe", "ignore"],
      detached: true,
    });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      out += text;
      // Something it started in the background can keep the output open.
      if (out.split(MARK).length > 2) finish();
    });
    const finish = () => {
      clearTimeout(timer);
      child.stdout.destroy();
      try {
        if (child.pid && child.exitCode === null) process.kill(-child.pid, "SIGKILL");
      } catch {
        // It has just ended.
      }
      const path = out.split(MARK)[1];
      done(path?.includes("/") ? path : null);
    };
    const timer = setTimeout(finish, giveUpMs);
    child.on("error", finish);
    child.on("close", finish);
  });
}

export async function useLoginEnv(home: string, log: Log): Promise<void> {
  // Started from a terminal, it has all of this already.
  if (process.platform !== "darwin" || process.env.TERM) return;
  if (!process.env.LC_ALL && !process.env.LC_CTYPE) process.env.LANG ??= "en_US.UTF-8";
  const file = join(home, "login-path");
  const inherited = process.env.PATH;
  const use = (path: string) => {
    process.env.PATH = mergePath(path, inherited);
  };
  let kept = "";
  try {
    kept = readFileSync(file, "utf8");
  } catch {
    // The first start.
  }
  if (kept) use(kept);
  const shell = process.env.SHELL || userInfo().shell || "/bin/zsh";
  const asked = askShell(shell).then((path) => {
    if (!path)
      return log(
        `${shell} didn't say its PATH; ${kept ? "using the last one" : "going on without"}`,
      );
    use(path);
    if (path !== kept) writeFileSync(file, path, { mode: 0o600 });
  });
  const settled = asked.catch((e) => log(`login PATH: ${(e as Error).message}`));
  if (!kept)
    await Promise.race([settled, new Promise((r) => setTimeout(r, FIRST_WAIT_MS).unref())]);
}
