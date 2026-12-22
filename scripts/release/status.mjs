// `pnpm release:status`: what is built, signed and published for this checkout's version. Reads only.
import { join } from "node:path";
import { isMain, repoRoot } from "../lib/proc.mjs";
import { createSteps, runMain, StepError } from "../lib/steps.mjs";
import { reader } from "./github.mjs";
import { readHalf, releaseApp, releaseRoot } from "./half.mjs";

const MIN = 60_000;

async function main() {
  const app = releaseApp();
  const tag = `v${app.version}`;
  // The answers are what matters here, not the steps; a failed one still prints itself.
  const print = (line) => line.startsWith("✔") || console.log(line);
  const steps = createSteps({ logDir: join(releaseRoot, "logs", "status"), print });
  const git = (args) =>
    steps.run(`git ${args[0]}`, "git", args, { cwd: repoRoot, limitMs: MIN }).then((s) => s.trim());
  const row = (label, text) => console.log(`${label.padEnd(10)}${text}`);

  const head = await git(["rev-parse", "HEAD"]);
  const changes = await git(["status", "--porcelain"]);
  const state = changes ? ", with uncommitted changes" : "";
  row("checkout", `${app.version} at ${head.slice(0, 8)}${state}`);

  await steps.task("read both halves", 5 * MIN, async () => {
    for (const [platform, { pubkey }] of Object.entries(app.platforms)) {
      const dir = join(releaseRoot, app.version, platform);
      const { half, problem } = await readHalf(dir, { version: app.version, pubkey });
      const from =
        half &&
        `built ${half.builtAt.slice(0, 16).replace("T", " ")} UTC from ${half.commit.slice(0, 8)}`;
      const old = half && half.commit !== head ? " (not this commit)" : "";
      if (problem) row(platform, half ? `${from}${old}, but ${problem}` : problem);
      else row(platform, `${from}${old}, signed with the key installs trust`);
    }
  });

  try {
    await steps.task(`ask GitHub about ${tag}`, MIN, async (step) => {
      const github = reader(app.repo, step);
      const release = await github.release(tag);
      const latest = await github.latestTag();
      let published = "not published";
      if (release?.draft) published = "an unfinished draft";
      else if (release?.prerelease)
        published = "published as a prerelease; installs aren't offered it";
      else if (release) published = "published";
      row("GitHub", `${tag}: ${published}. Installs are offered ${latest}.`);
    });
  } catch (e) {
    if (!(e instanceof StepError)) throw e;
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url)) await runMain(main);
