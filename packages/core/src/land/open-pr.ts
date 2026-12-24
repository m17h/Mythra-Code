// The last step of a pull request Land, once its branch is pushed: open the pull request, or find the one
// that's open already and bring its words up to date.
import { GhError, type GitHubRepo, type PullRequest, type PullRequests } from "@mythra/git";
import type { LandRecord } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { sha256Hex } from "../store/hash.ts";
import type { Landable } from "./facts.ts";
import { type LandPatch, landNeedsSignIn, whyStopped } from "./record.ts";
import { landWords } from "./words.ts";

/** What this step needs of the running Land (`LandJob`). */
interface Job {
  readonly core: EngineCore;
  readonly x: Landable;
  readonly land: LandRecord;
  ready(): void;
  message(): Promise<Words>;
  update(patch: LandPatch): Promise<void>;
  stop(patch: LandPatch, notice: string): Promise<void>;
}

interface Words {
  title: string;
  body: string;
}

/** GitHub hands a body back with line ends of its own. */
const digest = (w: Words) =>
  sha256Hex(`${w.title.trim()}\n${w.body.replaceAll("\r\n", "\n").trim()}`).slice(0, 32);

export async function openPullRequest(
  job: Job,
  o: { pulls: PullRequests; repo: GitHubRepo; base: string; name: string },
): Promise<void> {
  const { pulls, repo, base } = o;
  const head = job.x.branch;
  const repoName = `${repo.owner}/${repo.name}`;
  const words = await job.message();
  const open = await pulls.find({ repo, head, base });
  let opened: (PullRequest & { existed: boolean }) | null =
    open?.state === "OPEN" ? { ...open, existed: true } : null;
  if (!opened) {
    job.ready();
    await job.update({ pr: { state: "intent", repo: repoName, base } });
    try {
      opened = await pulls.create({ repo, head, base, ...words });
    } catch (err) {
      // No answer: it may be open, which only a later look can tell (never a second create).
      const unknown = err instanceof GhError && err.code === "timeout";
      const error = unknown ? landWords.prUnknown : whyStopped(err);
      const pr = unknown ? { state: "unknown" as const, repo: repoName, base } : undefined;
      const signIn = landNeedsSignIn(err) ? (true as const) : undefined;
      await job.stop({ state: "failed", error, pr, signIn }, landWords.failed(error));
      return;
    }
  }
  const { number, url, existed } = opened;
  const prWords = existed ? await refreshWords(job, o, number, words) : digest(words);
  const pr = { state: "open" as const, repo: repoName, base, url, number };
  await job.stop({ state: "prOpen", pr, prWords }, landWords.prOpened(number, o.name, existed));
}

/**
 * Gives a pull request that was open already the new commit's words, unless someone changed the ones
 * Mythra gave it. Its commits are there by now, so nothing here fails the Land.
 */
async function refreshWords(
  job: Job,
  o: { pulls: PullRequests; repo: GitHubRepo },
  number: number,
  words: Words,
): Promise<string | undefined> {
  const wrote = job.land.prWords;
  if (!wrote || wrote === digest(words)) return wrote;
  try {
    if (digest(await o.pulls.view({ repo: o.repo, number })) !== wrote) return undefined;
    await o.pulls.update({ repo: o.repo, number, ...words });
    return digest(words);
  } catch (err) {
    job.core.log(`updating pull request #${number} failed`, err);
    return wrote;
  }
}
