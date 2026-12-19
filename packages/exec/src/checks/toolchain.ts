// Toolchain versions recorded with each check run (I-K1). Only allowlisted tools are probed, with
// fixed `--version` lines: the first word of a check command could be the project's own script.
import type { Env, Spawner } from "../spawner.ts";

const VERSION_ARGS: Record<string, string> = {
  node: "--version",
  pnpm: "--version",
  npm: "--version",
  yarn: "--version",
  bun: "--version",
  deno: "--version",
  cargo: "--version",
  rustc: "--version",
  python: "--version",
  uv: "--version",
  poetry: "--version",
  pytest: "--version",
  ruff: "--version",
  mypy: "--version",
  make: "--version",
  just: "--version",
  go: "version",
  dotnet: "--version",
};
const IMPLIES: Record<string, string[]> = {
  pnpm: ["node"],
  npm: ["node"],
  npx: ["node"],
  yarn: ["node"],
  cargo: ["rustc"],
  uv: ["python"],
  poetry: ["python"],
};

/** The tools a check command uses that are worth recording, e.g. `pnpm test` → node, pnpm. */
export function toolsFor(command: string): string[] {
  const tools = new Set<string>();
  for (const part of command.split(/&&|\|\||;|\|/)) {
    const first = /^\s*(?:[A-Z_][A-Z0-9_]*=\S*\s+)*([\w.-]+)/i.exec(part)?.[1]?.toLowerCase();
    if (!first) continue;
    const name = first.replace(/\.(exe|cmd|bat)$/, "");
    for (const t of [name, ...(IMPLIES[name] ?? [])]) if (t in VERSION_ARGS) tools.add(t);
  }
  return [...tools].sort();
}

/**
 * The environment for a probe Mythra starts on its own: the user's PATH and the system basics,
 * without variables that make a tool load or run project code. quirk: PLATFORM-023
 */
export function probeEnv(base: Env = process.env): Env {
  const keep =
    /^(PATH|PATHEXT|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|TMP|TEMP|TMPDIR|LANG|LC_ALL|COMSPEC|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|RUSTUP_HOME|CARGO_HOME)$/i;
  const env: Env = {};
  for (const [k, v] of Object.entries(base)) if (keep.test(k)) env[k] = v;
  return env;
}

export interface ProbeOptions {
  cwd: string;
  env?: Env;
  /** Per probe. Default 5 s. quirk: PLATFORM-013 */
  timeoutMs?: number;
}

async function probeOne(spawner: Spawner, tool: string, o: ProbeOptions): Promise<string> {
  const proc = spawner.spawn({
    command: { kind: "shell", line: `${tool} ${VERSION_ARGS[tool]}` },
    cwd: o.cwd,
    env: probeEnv(o.env),
  });
  let out = "";
  const collect = (b: Buffer) => {
    if (out.length < 4096) out += b.toString("utf8");
  };
  proc.onStdout(collect);
  proc.onStderr(collect);
  const timer = setTimeout(() => void proc.killTree(), o.timeoutMs ?? 5_000);
  try {
    const info = await proc.exited;
    if (info.kind !== "exit" || info.code !== 0) return "unavailable";
    const line =
      out
        .split(/\r?\n/)
        .find((l) => l.trim())
        ?.trim() ?? "";
    return line.slice(0, 200) || "unavailable";
  } finally {
    clearTimeout(timer);
  }
}

/** Version lines of the tools a command uses; `unavailable` for a tool that didn't answer. */
export async function probeToolchain(
  spawner: Spawner,
  command: string,
  o: ProbeOptions,
): Promise<Record<string, string>> {
  const tools = toolsFor(command);
  const versions = await Promise.all(tools.map((t) => probeOne(spawner, t, o)));
  return Object.fromEntries(tools.map((t, i) => [t, versions[i] as string]));
}
