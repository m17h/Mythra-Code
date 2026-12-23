// What Git said about commits, kept: whether one follows the other, how far apart they are, what
// changed between them. A commit's id fixes its whole history, so the answer never changes, and
// Land's and Plans' previews ask the same again each time a page opens or a step begins.
import { existsSync } from "node:fs";
import path from "node:path";
import { knownLocation } from "./known-repo.ts";
import { normalizePath } from "./paths.ts";

const MAX_ANSWERS = 512;
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const answers = new Map<string, Promise<unknown>>();

/**
 * `ask`'s answer to `question` about these commits, from the last time if there was one. Anything
 * but whole commit ids is asked anew, and so is everything in a shallow clone, whose history grows.
 */
export async function betweenCommits<T>(
  cwd: string,
  question: string,
  commits: readonly string[],
  ask: () => Promise<T>,
): Promise<T> {
  const loc = commits.every((c) => COMMIT.test(c)) && (await knownLocation(normalizePath(cwd)));
  if (!loc || existsSync(path.join(loc.commonDir, "shallow"))) return ask();
  const key = [loc.commonDir, question, ...commits].join("\0");
  const answer = (answers.get(key) as Promise<T> | undefined) ?? ask();
  answers.delete(key);
  answers.set(key, answer);
  if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value as string);
  // One that failed is asked again next time.
  answer.catch(() => answers.get(key) === answer && answers.delete(key));
  return answer;
}
