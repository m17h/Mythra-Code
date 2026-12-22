// `pnpm release:promote`: makes a published prerelease the latest release. From then on every install,
// 1.x included, is offered it (PLAN.md section 4).
//
//   --dry-run             everything but the change: what would happen, and what's in the way
//   --confirm <version>   promotes that version, which must be this checkout's
import { join } from "node:path";
import { isMain } from "../lib/proc.mjs";
import { createSteps, runMain } from "../lib/steps.mjs";
import { gh, reader } from "./github.mjs";
import { releaseApp, releaseRoot } from "./half.mjs";
import { intent } from "./intent.mjs";
import { readSignature } from "./minisign.mjs";

const MIN = 60_000;

/** What latest.json must get right, or installs would be offered something they can't take. */
function feedProblems(app, feed, assets) {
  const problems = feed.version === app.version ? [] : [`it offers ${feed.version}`];
  for (const { target, pubkey } of Object.values(app.platforms)) {
    const { url, signature = "" } = feed.platforms?.[target] ?? {};
    if (!assets.some((a) => a.browser_download_url === url && a.state === "uploaded")) {
      problems.push(`${target}: ${url ?? "its file"} isn't in the release`);
      continue;
    }
    try {
      const signed = readSignature(signature, pubkey);
      if (signed.version !== app.version) problems.push(`${target}: signed as ${signed.version}`);
    } catch (e) {
      problems.push(`${target}: ${e.message}`);
    }
  }
  return problems.map((problem) => `latest.json: ${problem}`);
}

async function look({ app, tag, steps, run }) {
  const blockers = [];
  if (app.version.includes("-")) {
    blockers.push(`${app.version} is a test version, and every install would update to it`);
  }
  const current = await steps.task(`ask GitHub about ${tag}`, MIN, async (step) => {
    const github = reader(app.repo, step, run);
    const release = await github.release(tag);
    if (!release || release.draft) {
      blockers.push(`${tag} isn't published yet (pnpm release:publish)`);
    } else if (!release.prerelease) {
      blockers.push(`${tag} is a full release already`);
    } else {
      const feed = release.assets.find((asset) => asset.name === "latest.json");
      const text = feed && (await github.asset(feed.id));
      if (text) blockers.push(...feedProblems(app, JSON.parse(text), release.assets));
      else blockers.push(`${tag} has no latest.json`);
    }
    return github.latestTag();
  });
  return { current, blockers };
}

/** The whole command. Resolves to whether nothing was in the way. */
export async function promote({ app, steps, confirmed, print = console.log, run = gh }) {
  const tag = `v${app.version}`;
  const { current, blockers } = await look({ app, tag, steps, run });
  print(`\n${app.repo}: installs are offered ${current} now, and would be offered ${tag}`);
  if (blockers.length > 0) {
    print(`\nNot ready to promote:\n${blockers.map((why) => `  - ${why}`).join("\n")}`);
  }
  if (!confirmed || blockers.length > 0) {
    print(`\n${confirmed ? "Stopped" : "Dry run"}: nothing was changed.`);
    return blockers.length === 0;
  }
  await steps.task(`make ${tag} the latest release`, 2 * MIN, async (step) => {
    const args = ["release", "edit", tag, "--prerelease=false", "--latest", "--repo", app.repo];
    const { code } = await run(args, step);
    if (code !== 0) throw new Error(`gh exit code ${code}`);
    const latest = await reader(app.repo, step, run).latestTag();
    if (latest !== tag) throw new Error(`GitHub still says ${latest} is the latest`);
  });
  print(`\n${tag} is the latest release. Every install is offered it from now on.`);
  return true;
}

async function main() {
  const app = releaseApp();
  const { confirmed } = intent("release:promote", app.version);
  const steps = createSteps({ logDir: join(releaseRoot, "logs", "promote") });
  if (!(await promote({ app, steps, confirmed }))) process.exitCode = 1;
}

if (isMain(import.meta.url)) await runMain(main);
