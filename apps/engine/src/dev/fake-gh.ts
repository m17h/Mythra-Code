// A fake `gh` for the UI dev harness and Land's tests (M4.8): never the real GitHub. A Node script
// answers `auth status`, `repo create`, `pr create`, `pr list` and `pr view` from a JSON file
// (`signedOut`, the `repos` made, the pull requests) and logs every call; `merge(n)` marks one merged, as GitHub would. `pr create` for a head and
// base that already have an open one answers as gh does: "already exists", with its URL (GIT-026).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGh, type Gh } from "@mythra/git";

export interface FakeGh {
  gh: Gh;
  /** The Node script that plays gh, for an engine in another process. */
  script: string;
  /** Every call's arguments, joined by spaces, in order. */
  calls(): string[];
  merge(n: number): void;
}

const SCRIPT = (state: string, log: string, repo: string) => `
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
const db = JSON.parse(readFileSync(${JSON.stringify(state)}, "utf8"));
const opt = (n) => args[args.indexOf(n) + 1];
const pick = (p) => ({ number: p.number, url: p.url, state: p.state });
const out = (s) => process.stdout.write(s + "\\n");
if (db.signedOut) {
  process.stderr.write("You are not logged into any GitHub hosts. To log in, run: gh auth login\\n");
  process.exit(args[0] === "auth" ? 1 : 4);
}
if (args[0] === "repo") {
  const name = args[2];
  if (db.repos.includes(name)) {
    process.stderr.write("GraphQL: Name already exists on this account (createRepository)\\n");
    process.exit(1);
  }
  db.repos.push(name);
  writeFileSync(${JSON.stringify(state)}, JSON.stringify(db));
  const url = "https://github.com/sam-example/" + name;
  out(url);
  execFileSync("git", ["remote", "add", opt("--remote"), url + ".git"], { windowsHide: true });
  process.exit(0);
}
if (args[0] === "auth") { out("Logged in to github.com"); process.exit(0); }
if (args[1] === "create") {
  const open = db.prs.find((p) => p.head === opt("--head") && p.base === opt("--base") && p.state === "OPEN");
  if (open) {
    process.stderr.write('a pull request for branch "' + open.head + '" into branch "' + open.base + '" already exists:\\n' + open.url + "\\n");
    process.exit(1);
  }
  const number = db.prs.length + 1;
  const url = "https://github.com/${repo}/pull/" + number;
  db.prs.push({ number, url, state: "OPEN", head: opt("--head"), base: opt("--base") });
  writeFileSync(${JSON.stringify(state)}, JSON.stringify(db));
  out(url);
  process.exit(0);
}
if (args[1] === "list") {
  const mine = db.prs.filter((p) => p.head === opt("--head") && p.base === opt("--base"));
  out(JSON.stringify(mine.reverse().slice(0, 1).map(pick)));
  process.exit(0);
}
if (args[1] === "view") {
  const pr = db.prs.find((p) => String(p.number) === args[2]);
  if (!pr) { process.stderr.write("no pull request\\n"); process.exit(1); }
  out(JSON.stringify(pick(pr)));
  process.exit(0);
}
process.exit(2);
`;

/** Writes the fake into `dir` (created) for the GitHub repository `repo` ("owner/name"). */
export function fakeGh(dir: string, repo = "acme/web"): FakeGh {
  mkdirSync(dir, { recursive: true });
  const state = join(dir, "state.json");
  const log = join(dir, "calls.log");
  const script = join(dir, "gh.mjs");
  writeFileSync(state, JSON.stringify({ signedOut: false, repos: ["taken"], prs: [] }));
  writeFileSync(log, "");
  writeFileSync(script, SCRIPT(state, log, repo));
  return {
    gh: createGh({ command: [process.execPath, script] }),
    script,
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l !== ""),
    merge(n) {
      const db = JSON.parse(readFileSync(state, "utf8")) as {
        prs: { number: number; state: string }[];
      };
      for (const p of db.prs) if (p.number === n) p.state = "MERGED";
      writeFileSync(state, JSON.stringify(db));
    },
  };
}
