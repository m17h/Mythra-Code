// Receipt risk flags (product.md §2.6): a small set of facts about a diff that deserve a second
// look, each explainable in one line. Path rules come from file names; the line rules (skipped
// tests, credentials) read the added lines of at most SCAN_FILES files. A flag never copies a
// secret's value.
import type { CheckDefinition, RiskFlag } from "@mythra/protocol";

export interface DiffFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  from?: string | undefined;
  insertions: number;
  deletions: number;
  binary: boolean;
}

export interface RiskInput {
  files: readonly DiffFile[];
  stats: { files: number; insertions: number; deletions: number; binary: number };
  defs: readonly CheckDefinition[];
  /** The file's patch between the receipt's two trees, with the whole file around the changes. */
  wholePatch(path: string): Promise<string>;
  /** The patches of these files, by path, with nothing around the changes. */
  patches(paths: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** Added lines are read from at most this many files. */
const SCAN_FILES = 40;
const MAX_PATHS = 50;
const LARGE_LINES = 1000;
const LARGE_FILES = 50;

const base = (p: string): string => p.slice(p.lastIndexOf("/") + 1).toLowerCase();

function isTestPath(path: string): boolean {
  const p = path.toLowerCase();
  return (
    /(^|\/)(__tests__|__snapshots__|tests?|specs?|e2e)\//.test(p) ||
    /\.(test|spec)\.[cm]?[jt]sx?(\.snap)?$/.test(p) ||
    /(_test\.(go|py|rs|rb)|_spec\.rb)$/.test(p) ||
    /(^|\/)test_[^/]+\.py$/.test(p) ||
    /(tests?|spec)\.cs$/.test(p)
  );
}

const LOCKFILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "poetry.lock",
  "pipfile.lock",
  "uv.lock",
  "gemfile.lock",
  "go.sum",
  "composer.lock",
  "packages.lock.json",
]);

const MANIFESTS = new Set([
  "package.json",
  "cargo.toml",
  "pyproject.toml",
  "pipfile",
  "go.mod",
  "gemfile",
  "composer.json",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
]);
const isManifest = (p: string): boolean =>
  MANIFESTS.has(base(p)) || /^requirements[^/]*\.txt$/.test(base(p)) || base(p).endsWith(".csproj");

const isCi = (p: string): boolean =>
  /^(\.github\/(workflows|actions)\/|\.circleci\/|\.buildkite\/)/.test(p) ||
  /^(\.gitlab-ci\.yml|azure-pipelines\.yml|jenkinsfile|\.travis\.yml|bitbucket-pipelines\.yml)$/.test(
    p.toLowerCase(),
  );

const CONFIG = [
  /^tsconfig[^/]*\.json$/,
  /^jsconfig\.json$/,
  /^biome\.jsonc?$/,
  /^\.eslintrc/,
  /^eslint\.config\./,
  /^\.prettierrc/,
  /^prettier\.config\./,
  /^(vite|vitest|jest|webpack|rollup|babel|playwright|tsup)\.config\./,
  /^\.babelrc/,
  /^\.dependency-cruiser\./,
  /^(ruff\.toml|\.flake8|setup\.cfg|tox\.ini|pytest\.ini|mypy\.ini|conftest\.py)$/,
  /^(\.golangci\.ya?ml|rustfmt\.toml|clippy\.toml|rust-toolchain(\.toml)?)$/,
  /^(makefile|cmakelists\.txt|dockerfile|docker-compose[^/]*\.ya?ml)$/,
  /^(\.gitignore|\.gitattributes|\.editorconfig|\.nvmrc|\.node-version)$/,
  /^(turbo\.json|nx\.json|pnpm-workspace\.yaml|lerna\.json)$/,
];
const isConfig = (p: string): boolean => CONFIG.some((r) => r.test(base(p)));

/** Configuration that decides which tests run and how. */
export const isTestConfig = (p: string): boolean =>
  /^((vite|vitest|jest|playwright)\.config\..+|pytest\.ini|tox\.ini|setup\.cfg|conftest\.py)$/.test(
    base(p),
  );

const isSecretFile = (p: string): boolean => {
  const b = base(p);
  if (/^\.env(\..+)?$/.test(b)) return !/\.(example|sample|template|dist)$/.test(b);
  return (
    /\.(pem|key|p12|pfx|keystore|jks)$/.test(b) ||
    /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/.test(b) ||
    /^(credentials\.json|\.netrc|\.npmrc|\.pypirc|secrets\.(json|ya?ml|toml))$/.test(b)
  );
};

const SKIPS =
  /\b(it|test|describe|context|suite)\.(skip|only|todo)\s*\(|\bx(it|describe|test)\s*\(|@pytest\.mark\.(skip|xfail)|@unittest\.skip|#\[ignore\]|\bt\.Skip(Now)?\(|@(Disabled|Ignore)\b/;

const SECRETS: readonly { re: RegExp; what: string }[] = [
  { re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/, what: "a private key" },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, what: "an AWS access key" },
  { re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/, what: "a GitHub token" },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/, what: "a Slack token" },
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/, what: "an Anthropic API key" },
  { re: /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{32,}/, what: "an OpenAI API key" },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/, what: "a Google API key" },
  { re: /\b[rs]k_live_[0-9A-Za-z]{16,}/, what: "a Stripe live key" },
];

/** What a line looks like it holds, or null. Documented placeholders are ignored. */
export function secretIn(line: string): string | null {
  for (const s of SECRETS) {
    const m = s.re.exec(line);
    if (m && !/example|dummy|fake|xxxx/i.test(m[0])) return s.what;
  }
  return null;
}

/** The added lines of a unified patch (headers skipped). */
function addedLines(patch: string): string[] {
  const out: string[] = [];
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++ ")) out.push(line.slice(1));
  }
  return out;
}

const DEP_KEYS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "overrides",
  "resolutions",
];

/** Whether a package.json patch (with the whole file as context) changed a dependency section. */
function packageDepsChanged(patch: string): boolean {
  const before: string[] = [];
  const after: string[] = [];
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    if (!inHunk || line.startsWith("@@") || line.startsWith("\\")) continue;
    const t = line.charAt(0);
    if (t === " " || t === "-") before.push(line.slice(1));
    if (t === " " || t === "+") after.push(line.slice(1));
  }
  try {
    const a = before.length ? (JSON.parse(before.join("\n")) as Record<string, unknown>) : {};
    const b = after.length ? (JSON.parse(after.join("\n")) as Record<string, unknown>) : {};
    return DEP_KEYS.some((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
  } catch {
    return true; // not parseable: say so rather than stay quiet
  }
}

/**
 * An approved check's pinned input (package.json, a Makefile) that the diff edited. A reproduction
 * check runs its approved scripts whatever the diff did, and has a flag of its own (M4.4).
 */
function checkInputRisks(defs: readonly CheckDefinition[], paths: string[]): RiskFlag[] {
  const changed = new Set(paths.map((p) => p.replaceAll("\\", "/")));
  const hit = new Set<string>();
  for (const d of defs) {
    if (d.state === "disabled" || d.kind === "reproduction") continue;
    for (const input of d.inputs ?? []) {
      const rel = input.replaceAll("\\", "/").replace(/^\.\//, "");
      if (changed.has(rel)) hit.add(rel);
    }
  }
  if (hit.size === 0) return [];
  return [{ kind: "checkInputChanged", paths: [...hit].sort() }];
}

type Kind = RiskFlag["kind"];

/** The receipt's risk flags, in a fixed order. */
export async function riskFlags(i: RiskInput): Promise<RiskFlag[]> {
  const hits = new Map<Kind, { paths: Set<string>; detail?: string }>();
  const flag = (kind: Kind, path: string, detail?: string): void => {
    const h = hits.get(kind) ?? { paths: new Set<string>() };
    h.paths.add(path);
    if (detail && !h.detail) h.detail = detail;
    hits.set(kind, h);
  };
  const scan: DiffFile[] = [];
  for (const f of i.files) {
    const test = isTestPath(f.path) || (f.from !== undefined && isTestPath(f.from));
    if (test && f.status === "deleted") flag("testsDeleted", f.path);
    else if (test && f.status !== "added") flag("testsModified", f.path);
    if (!test && f.status === "deleted") flag("filesDeleted", f.path);
    if (LOCKFILES.has(base(f.path))) flag("lockfileChanged", f.path);
    else if (isManifest(f.path) && base(f.path) !== "package.json") {
      flag("dependencyChanged", f.path);
    }
    if (isCi(f.path)) flag("ciChanged", f.path);
    if (isConfig(f.path)) flag("configChanged", f.path);
    if (isSecretFile(f.path)) flag("secretFileTouched", f.path);
    if (f.binary) flag("binaryChanged", f.path);
    const text = !f.binary && f.status !== "deleted" && f.insertions > 0;
    if (text && !LOCKFILES.has(base(f.path)) && scan.length < SCAN_FILES) scan.push(f);
  }
  // A manifest holds no tests, and its secrets would sit in .npmrc.
  const manifests = scan.filter((f) => base(f.path) === "package.json");
  for (const f of manifests) {
    if (packageDepsChanged(await i.wholePatch(f.path))) flag("dependencyChanged", f.path);
  }
  const rest = scan.filter((f) => !manifests.includes(f));
  const patches = rest.length > 0 ? await i.patches(rest.map((f) => f.path)) : new Map();
  for (const f of rest) {
    const lines = addedLines(patches.get(f.path) ?? "");
    if (isTestPath(f.path) && lines.some((l) => SKIPS.test(l))) flag("testsSkipped", f.path);
    for (const l of lines) {
      const what = secretIn(l);
      if (what) {
        flag("secretAdded", f.path, `${f.path}: looks like ${what}`);
        break;
      }
    }
  }
  const s = i.stats;
  if (s.insertions + s.deletions > LARGE_LINES || s.files > LARGE_FILES) {
    hits.set("largeDiff", {
      paths: new Set(),
      detail: `${s.files} files, +${s.insertions} -${s.deletions}`,
    });
  }
  const out: RiskFlag[] = [];
  for (const kind of ORDER) {
    if (kind === "checkInputChanged") {
      out.push(...checkInputRisks(i.defs, [...i.files.map((f) => f.path)]));
      continue;
    }
    const h = hits.get(kind);
    if (!h) continue;
    const paths = [...h.paths].sort();
    const detail = h.detail ?? (paths.length > MAX_PATHS ? `${paths.length} files` : undefined);
    out.push({ kind, paths: paths.slice(0, MAX_PATHS), ...(detail ? { detail } : {}) });
  }
  return out;
}

const ORDER: readonly Kind[] = [
  "secretAdded",
  "secretFileTouched",
  "testsDeleted",
  "testsSkipped",
  "testsModified",
  "checkInputChanged",
  "ciChanged",
  "dependencyChanged",
  "lockfileChanged",
  "configChanged",
  "filesDeleted",
  "largeDiff",
  "binaryChanged",
];
