// The instruction files each provider loads by itself, and which layers need explicit injection.
// - Claude Code: ~/.claude/CLAUDE.md, then CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md from
//   the repo root down to the checkout. Isolated sessions run with no setting sources: nothing loads.
// - Codex: $CODEX_HOME/AGENTS.override.md, else AGENTS.md; then per folder from the repo root down,
//   AGENTS.override.md, else AGENTS.md. Isolated sessions get a private CODEX_HOME, so the user's
//   global file needs injection, while project files still load.
// - A Relay `globalFilePath` the provider doesn't read itself always needs injection.
import { dirname, join, resolve } from "node:path";
import { readRelayConfig, relayAgent } from "./config.ts";
import { codexHomeDir, defaultRelayEnv, PROVIDERS, type Provider, type RelayEnv } from "./env.ts";
import { readCapped, tryRealpath, tryStat } from "./fsutil.ts";
import { samePath } from "./paths.ts";

export const INJECT_FILE_CAP = 128 * 1024;
export const INJECT_TOTAL_CAP = 256 * 1024;
const RELAY_BLOCK = "<!-- agent-relay:start";

export type InstructionSource = "claude-user" | "codex-home" | "relay-global" | "project";

export interface InstructionLayer {
  provider: Provider;
  scope: "global" | "project" | "local";
  source: InstructionSource;
  path: string;
  realPath: string;
  bytes: number;
  native: boolean;
  needsInjection: boolean;
  /** The file holds Agent Relay's managed skills block. */
  relayBlock: boolean;
  /** Content to inject, capped; null when the provider loads the file itself. */
  injection: { content: string; truncated: boolean } | null;
  /** Needed injection but the 256 KiB total was already used. */
  omitted: boolean;
}

export interface ResolveInstructionsOptions {
  env?: RelayEnv | undefined;
  checkout?: string | null | undefined;
  providers?: readonly Provider[] | undefined;
  isolated?: Partial<Record<Provider, boolean>> | undefined;
}

export interface InstructionsResolution {
  layers: InstructionLayer[];
  injectedBytes: Record<Provider, number>;
  caps: { perFile: number; total: number };
}

async function exists(p: string): Promise<boolean> {
  const s = await tryStat(p);
  return !!s?.isFile() && s.size > 0;
}

/** Folders from the repo root (nearest ancestor with `.git`) down to the checkout. */
export async function projectChain(checkoutReal: string): Promise<string[]> {
  const chain: string[] = [];
  let dir = checkoutReal;
  for (;;) {
    chain.unshift(dir);
    if (await tryStat(join(dir, ".git"))) return chain;
    const up = dirname(dir);
    if (up === dir) return [checkoutReal];
    dir = up;
  }
}

interface Candidate {
  scope: InstructionLayer["scope"];
  source: InstructionSource;
  path: string;
  native: boolean;
}

async function candidates(
  provider: Provider,
  env: RelayEnv,
  chain: string[],
  isolated: boolean,
  relayGlobal: string | null,
): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const nativeGlobals: string[] = [];
  if (provider === "claude") {
    const g = join(env.home, ".claude", "CLAUDE.md");
    nativeGlobals.push(g);
    out.push({ scope: "global", source: "claude-user", path: g, native: !isolated });
  } else {
    const home = codexHomeDir(env);
    const override = join(home, "AGENTS.override.md");
    const g = (await exists(override)) ? override : join(home, "AGENTS.md");
    nativeGlobals.push(override, join(home, "AGENTS.md"));
    out.push({ scope: "global", source: "codex-home", path: g, native: !isolated });
  }
  if (relayGlobal && !nativeGlobals.some((g) => samePath(g, relayGlobal))) {
    out.push({ scope: "global", source: "relay-global", path: relayGlobal, native: false });
  }
  for (const dir of chain) {
    if (provider === "claude") {
      const native = !isolated;
      out.push({ scope: "project", source: "project", path: join(dir, "CLAUDE.md"), native });
      out.push({
        scope: "project",
        source: "project",
        path: join(dir, ".claude", "CLAUDE.md"),
        native,
      });
      out.push({ scope: "local", source: "project", path: join(dir, "CLAUDE.local.md"), native });
    } else {
      const override = join(dir, "AGENTS.override.md");
      const p = (await exists(override)) ? override : join(dir, "AGENTS.md");
      out.push({ scope: "project", source: "project", path: p, native: true });
    }
  }
  return out;
}

function capText(buf: string, maxBytes: number): { text: string; truncated: boolean } {
  const b = Buffer.from(buf, "utf8");
  if (b.length <= maxBytes) return { text: buf, truncated: false };
  return { text: b.subarray(0, maxBytes).toString("utf8").replace(/�$/, ""), truncated: true };
}

export async function resolveInstructions(
  opts: ResolveInstructionsOptions = {},
): Promise<InstructionsResolution> {
  const env = opts.env ?? defaultRelayEnv();
  const cfg = await readRelayConfig(env);
  const checkoutReal = opts.checkout ? await tryRealpath(resolve(opts.checkout)) : null;
  const chain = checkoutReal ? await projectChain(checkoutReal) : [];
  const layers: InstructionLayer[] = [];
  const injectedBytes: Record<Provider, number> = { claude: 0, codex: 0 };
  for (const provider of opts.providers ?? PROVIDERS) {
    const isolated = !!opts.isolated?.[provider];
    const agent = relayAgent(cfg, provider);
    const relayGlobal = agent?.enabled ? agent.globalFilePath : null;
    const seen = new Set<string>();
    for (const c of await candidates(provider, env, chain, isolated, relayGlobal)) {
      if (!(await exists(c.path))) continue;
      const realPath = (await tryRealpath(c.path)) ?? c.path;
      if (seen.has(realPath)) continue;
      seen.add(realPath);
      const needsInjection = !c.native;
      const remaining = INJECT_TOTAL_CAP - injectedBytes[provider];
      const read = await readCapped(c.path, needsInjection ? INJECT_FILE_CAP : 64 * 1024);
      if (!read) continue;
      let injection: InstructionLayer["injection"] = null;
      let omitted = false;
      if (needsInjection) {
        if (remaining <= 0) omitted = true;
        else {
          const capped = capText(read.text, Math.min(INJECT_FILE_CAP, remaining));
          injection = { content: capped.text, truncated: capped.truncated || read.truncated };
          injectedBytes[provider] += Buffer.byteLength(capped.text, "utf8");
        }
      }
      layers.push({
        provider,
        scope: c.scope,
        source: c.source,
        path: c.path,
        realPath,
        bytes: read.bytes,
        native: c.native,
        needsInjection,
        relayBlock: read.text.includes(RELAY_BLOCK),
        injection,
        omitted,
      });
    }
  }
  return { layers, injectedBytes, caps: { perFile: INJECT_FILE_CAP, total: INJECT_TOTAL_CAP } };
}
