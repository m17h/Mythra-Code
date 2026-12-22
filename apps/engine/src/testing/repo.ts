import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

/** Written into the file directly: each `git config` would be one more process to start. */
const CONFIG = `[user]
	email = test@example.invalid
	name = Test
[commit]
	gpgsign = false
[core]
	autocrlf = false
`;

/** Makes `dir` a repository whose `main` holds one commit of the files already in it, or none yet. */
export function initRepo(dir: string, o: { commit?: boolean } = {}): void {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      stdio: "pipe",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    });
  git("init", "-q", "--template=", "-b", "main");
  appendFileSync(join(dir, ".git", "config"), CONFIG);
  if (o.commit === false) return;
  git("add", ".");
  git("commit", "-q", "-m", "init");
}
