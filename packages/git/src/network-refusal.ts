// What a network command's failure means: whether the server turned it away over who's asking, whether an
// untrusted project's own settings were missing, and the words for the user.
import { GitError } from "./errors.ts";
import type { RunResult } from "./run.ts";

export type Refusal = "noCredential" | "denied" | "workflow";

/** Whether the server turned the command away over who's asking, so that nothing happened there. */
export function refusal(r: RunResult): Refusal | null {
  if (r.code === 0) return null;
  const text = `${r.stderr}\n${r.stdout.subarray(0, 64 * 1024).toString("utf8")}`;
  // quirk: GIT-040
  if (/without `?workflows?`? (scope|permission)/i.test(text)) return "workflow";
  if (
    /could not read (Username|Password)|transport '[^']*' not allowed|terminal prompts disabled|Authentication failed|Invalid username or (password|token)|Bad credentials|error: 401|Cannot prompt because|Authentication required|Permission denied \(publickey|Host key verification failed/i.test(
      text,
    )
  ) {
    return "noCredential";
  }
  if (
    /error: 40[34]\b|Permission to \S+ denied|repository not granted|Repository not found|repository '[^']*' not found|Authorization error/i.test(
      text,
    )
  ) {
    return "denied";
  }
  return null;
}

// quirk: GIT-053
/**
 * Why a command in an untrusted project failed, when trusting the project may be the way on; else null.
 * `ignored`: the project's own settings it ran without.
 */
export function needsTrust(r: RunResult, ignored: readonly string[]): string | null {
  if (r.code === 0) return null;
  if (/transport 'file' not allowed/.test(r.stderr)) {
    return "This project isn't trusted, and its remote is a folder on this computer, where a push can run that folder's Git hooks. Trust this project to push there.";
  }
  if (ignored.length === 0) return null;
  const offline = /Could not resolve host|Failed to connect|Connection (refused|timed out)/i;
  const missed = /SSL|certificate|unable to access|Could not read from remote|remote helper/i;
  if (refusal(r) === null && (offline.test(r.stderr) || !missed.test(r.stderr))) return null;
  const names = ignored.slice(0, 3).join(", ") + (ignored.length > 3 ? ", …" : "");
  return `This project isn't trusted, so Mythra didn't use what its own Git config sets (${names}). Trust this project to use it.`;
}

/** GitHub's own sentence, when it gave one (`remote: Write access to repository not granted.`). */
export function remoteSaid(stderr: string, token: string | null): string {
  const line = /^(?:remote|ERROR): *(\S.*)$/m.exec(stderr)?.[1]?.trim() ?? "";
  return (token ? line.split(token).join("…") : line).slice(0, 200);
}

export function notLetIn(
  why: Refusal | null,
  repo: { owner: string; name: string } | null,
  said: string,
  details: { args: readonly string[]; exitCode: number; stderr: string },
): GitError {
  const name = repo ? `${repo.owner}/${repo.name}` : "this repository";
  if (why === "workflow") {
    const message =
      "This push changes GitHub Actions workflows, which your sign-in doesn't cover. Sign out under Settings › GitHub and sign in to GitHub again.";
    return new GitError("github-denied", message, details);
  }
  if (why === "denied") {
    const message = `GitHub doesn't let the account Mythra is signed in to do this in ${name}.${said ? ` GitHub said: ${said}` : ""}`;
    return new GitError("github-denied", message, details);
  }
  return new GitError("github-sign-in", `Sign in to GitHub in Mythra to use ${name}.`, details);
}
