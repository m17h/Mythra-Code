// `pnpm release:publish`: puts both halves on GitHub as one prerelease, which no install is offered
// (PLAN.md section 4). `pnpm release:promote` then makes it the latest release.
//
//   --dry-run             everything but the upload: what would be published, and what's in the way
//   --confirm <version>   publishes that version, which must be this checkout's
//   --notes <file>        the release notes (docs/releases/<version>.md by default)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMain, repoRoot } from "../lib/proc.mjs";
import { createSteps, runMain } from "../lib/steps.mjs";
import { gh, reader } from "./github.mjs";
import { manifest, readHalf, releaseApp, releaseRoot } from "./half.mjs";
import { intent } from "./intent.mjs";

const MIN = 60_000;

/** Reads and checks everything, and writes latest.json next to the halves. Changes nothing online. */
async function prepare({ app, root, notesFile, steps, run }) {
  const { version } = app;
  const tag = `v${version}`;
  const blockers = [];
  const halves = await steps.task(`check both halves of ${version}`, 5 * MIN, async () => {
    const good = [];
    for (const [platform, { pubkey }] of Object.entries(app.platforms)) {
      const dir = join(root, version, platform);
      const read = await readHalf(dir, { version, pubkey });
      if (read.problem) blockers.push(`${platform} half: ${read.problem}`);
      else good.push({ dir, ...read });
    }
    return good;
  });
  const commits = new Set(halves.map(({ half }) => half.commit));
  if (commits.size > 1) blockers.push(`the halves come from different commits: ${[...commits]}`);
  const [commit] = commits;

  const notes = existsSync(notesFile) ? readFileSync(notesFile, "utf8").trim() : "";
  if (!notes) blockers.push(`no release notes in ${notesFile}`);

  await steps.task(`ask GitHub about ${tag}`, MIN, async (step) => {
    const github = reader(app.repo, step, run);
    const existing = await github.release(tag);
    if (existing?.draft) {
      const remove = `gh release delete ${tag} --repo ${app.repo}`;
      blockers.push(`a draft of ${tag} is left from an unfinished upload; delete it: ${remove}`);
    } else if (existing) {
      blockers.push(`${tag} is already published, and its files are never replaced`);
    }
    if (commit && !(await github.hasCommit(commit))) {
      blockers.push(`commit ${commit.slice(0, 8)} isn't on GitHub, so ${tag} can't point at it`);
    }
  });

  const feed = join(root, version, "latest.json");
  mkdirSync(join(root, version), { recursive: true });
  writeFileSync(feed, `${JSON.stringify(manifest({ app, notes, halves }), null, 2)}\n`);
  const files = halves.flatMap(({ dir, half }) =>
    half.files.map((file) => ({ ...file, path: join(dir, file.name) })),
  );
  return { tag, commit, feed, files, blockers };
}

/** The writes: a draft with every file, and once GitHub has them whole, the prerelease. */
async function upload({ app, notesFile, steps, run, plan: { tag, commit, feed, files } }) {
  const release = async (args, step) => {
    const { code } = await run(["release", ...args, "--repo", app.repo], step);
    if (code !== 0) throw new Error(`gh exit code ${code}`);
  };
  await steps.task(`upload ${tag} as a draft`, 45 * MIN, (step) => {
    const paths = [...files.map((file) => file.path), feed];
    const about = ["--title", `${app.productName} ${app.version}`, "--notes-file", notesFile];
    const how = ["--draft", "--prerelease", "--target", commit];
    return release(["create", tag, ...paths, ...how, ...about], step);
  });
  await steps.task("check what GitHub received", MIN, async (step) => {
    const { assets = [] } = (await reader(app.repo, step, run).release(tag)) ?? {};
    for (const { name, sha256 } of files) {
      const digest = assets.find((asset) => asset.name === name)?.digest;
      if (digest !== `sha256:${sha256}`) throw new Error(`${name} didn't arrive whole (${digest})`);
    }
  });
  await steps.task(`publish ${tag} as a prerelease`, 2 * MIN, async (step) => {
    await release(["edit", tag, "--draft=false", "--prerelease", "--latest=false"], step);
    const latest = await reader(app.repo, step, run).latestTag();
    if (latest === tag) throw new Error(`GitHub made ${tag} the latest release`);
  });
}

/** The whole command. Resolves to whether nothing was in the way. */
export async function publish({ confirmed, print = console.log, run = gh, ...options }) {
  const { app } = options;
  const plan = await prepare({ ...options, run });
  const { tag, commit, files, feed, blockers } = plan;
  print(`\n${app.productName} ${app.version} → ${app.repo} ${tag}, as a prerelease`);
  print(`  commit ${commit ?? "(none yet)"}`);
  for (const { name, size, sha256 } of files) {
    print(`  ${name}  ${(size / 2 ** 20).toFixed(1)} MiB  sha256 ${sha256}`);
  }
  print(`  latest.json:\n${readFileSync(feed, "utf8").trimEnd().replace(/^/gm, "    ")}`);
  if (blockers.length > 0) {
    print(`\nNot ready to publish:\n${blockers.map((why) => `  - ${why}`).join("\n")}`);
  }
  if (!confirmed || blockers.length > 0) {
    print(`\n${confirmed ? "Stopped" : "Dry run"}: nothing was uploaded.`);
  } else {
    await upload({ ...options, run, plan });
    print(`\nPublished as a prerelease: https://github.com/${app.repo}/releases/tag/${tag}`);
  }
  return blockers.length === 0;
}

async function main() {
  const app = releaseApp();
  const { confirmed, notes } = intent("release:publish", app.version, {
    options: { notes: { type: "string", default: `docs/releases/${app.version}.md` } },
  });
  const steps = createSteps({ logDir: join(releaseRoot, "logs", "publish") });
  const notesFile = resolve(repoRoot, notes);
  const ready = await publish({ app, root: releaseRoot, notesFile, steps, confirmed });
  if (!ready) process.exitCode = 1;
}

if (isMain(import.meta.url)) await runMain(main);
