// Live updates: watches Relay's settings.json and state.json, the library, every skill root and
// the instruction files, and reports a change with a fresh resolution. When Relay's settings move
// a folder (`libraryPath`, an agent's `skillsDir` / `globalFilePath`, or `enabled`), the watcher
// re-arms on the new folders, so agents get pointed at the right place.
import { type FSWatcher, watch } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type RelayConfig, readRelayConfig, relaySettingsChanges } from "./config.ts";
import { codexHomeDir, defaultRelayEnv, type Provider, type RelayEnv } from "./env.ts";
import { tryRealpath, tryStat } from "./fsutil.ts";
import { projectChain } from "./instructions.ts";
import { resolveSkills, type SkillResolution } from "./skills.ts";

export interface RelayChange {
  /** Relay settings fields that changed, e.g. `["agents.codex.skillsDir"]`; empty for file edits. */
  settingsChanged: string[];
  /** Files reported changed since the last event (may be empty when the OS gives no names). */
  paths: string[];
  config: RelayConfig;
  resolution: SkillResolution;
}

export interface RelayWatchOptions {
  env?: RelayEnv | undefined;
  checkout?: string | null | undefined;
  isolated?: Partial<Record<Provider, boolean>> | undefined;
  debounceMs?: number | undefined;
}

export interface RelayWatcher {
  /** Resolves once the first watchers are armed. */
  ready: Promise<void>;
  /** Re-reads everything now and emits a change. */
  refresh(): Promise<RelayChange>;
  /** Folders and files being watched (for diagnostics and tests). */
  watched(): string[];
  close(): void;
}

interface Target {
  path: string;
  recursive: boolean;
  /** Only these entry names count (non-recursive watches of busy folders such as ~/.codex). */
  names: string[] | null;
}

const INSTRUCTION_NAMES = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.override.md"];

/** A target for `p`, or for its parent filtered to `p`'s name when `p` doesn't exist yet. */
async function existingTarget(p: string, recursive: boolean): Promise<Target | null> {
  if ((await tryStat(p))?.isDirectory()) return { path: p, recursive, names: null };
  const parent = dirname(p);
  if ((await tryStat(parent))?.isDirectory())
    return { path: parent, recursive: false, names: [basename(p)] };
  return null;
}

async function targetsFor(
  env: RelayEnv,
  cfg: RelayConfig,
  res: SkillResolution,
  checkout: string | null,
): Promise<Target[]> {
  const t: (Target | null)[] = [];
  t.push(await existingTarget(cfg.configDir, false));
  if (cfg.libraryPath) t.push(await existingTarget(cfg.libraryPath, true));
  for (const r of res.roots) {
    if (!r.kinds.includes("relay-library")) t.push(await existingTarget(r.path, true));
  }
  const files = [join(env.home, ".claude", "CLAUDE.md"), join(codexHomeDir(env), "AGENTS.md")];
  files.push(join(codexHomeDir(env), "AGENTS.override.md"));
  for (const a of cfg.agents) if (a.globalFilePath) files.push(a.globalFilePath);
  const real = checkout ? await tryRealpath(checkout) : null;
  if (real) {
    for (const dir of await projectChain(real)) {
      for (const n of INSTRUCTION_NAMES) files.push(join(dir, n));
      files.push(join(dir, ".claude", "CLAUDE.md"));
    }
  }
  const byDir = new Map<string, Set<string>>();
  for (const f of files) {
    const set = byDir.get(dirname(f)) ?? new Set<string>();
    set.add(basename(f));
    byDir.set(dirname(f), set);
  }
  for (const [dir, names] of byDir) {
    if ((await tryStat(dir))?.isDirectory())
      t.push({ path: dir, recursive: false, names: [...names] });
  }
  // One watch per folder: a recursive or unfiltered watch covers the filtered ones.
  const merged = new Map<string, Target>();
  for (const x of t) {
    if (!x) continue;
    const prev = merged.get(x.path);
    if (!prev) merged.set(x.path, { ...x, names: x.names ? [...x.names] : null });
    else {
      prev.recursive ||= x.recursive;
      prev.names = prev.names && x.names ? [...new Set([...prev.names, ...x.names])] : null;
    }
  }
  return [...merged.values()];
}

function keyOf(targets: Target[]): string {
  return JSON.stringify(targets.map((t) => [t.path, t.recursive, t.names]).sort());
}

/** Calls `cb` whenever a relevant root changes. The engine refreshes new sessions and the next
 *  turn of running ones from `change.resolution`. */
export function onRelayChange(
  cb: (change: RelayChange) => void,
  opts: RelayWatchOptions = {},
): RelayWatcher {
  const env = opts.env ?? defaultRelayEnv();
  const checkout = opts.checkout ?? null;
  const debounceMs = opts.debounceMs ?? 300;
  let watchers: FSWatcher[] = [];
  let armedKey = "";
  let armed: Target[] = [];
  let prev: RelayConfig | null = null;
  let pending = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  let chain: Promise<unknown> = Promise.resolve();

  const schedule = (path: string | null) => {
    if (closed) return;
    if (path) pending.add(path);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void refresh().catch(() => {});
    }, debounceMs);
  };

  const arm = (targets: Target[]) => {
    const key = keyOf(targets);
    if (key === armedKey) return;
    for (const w of watchers) w.close();
    watchers = [];
    armedKey = key;
    armed = targets;
    for (const t of targets) {
      try {
        const w = watch(t.path, { recursive: t.recursive, persistent: false }, (_ev, name) => {
          const n = name ? String(name) : null;
          if (n && t.names && !t.names.includes(n)) return;
          if (n && /(^|[\\/])\.git([\\/]|$)/.test(n)) return;
          schedule(n ? join(t.path, n) : t.path);
        });
        w.on("error", () => {
          w.close();
          armedKey = ""; // re-arm on the next refresh
          schedule(t.path);
        });
        watchers.push(w);
      } catch {
        // The folder vanished between the check and the watch; the next refresh re-arms.
      }
    }
  };

  const doRefresh = async (): Promise<RelayChange> => {
    const config = await readRelayConfig(env);
    const settingsChanged = prev ? relaySettingsChanges(prev, config) : [];
    prev = config;
    const resolution = await resolveSkills({ env, checkout, isolated: opts.isolated });
    if (!closed) arm(await targetsFor(env, config, resolution, checkout));
    const paths = [...pending].sort();
    pending = new Set();
    return { settingsChanged, paths, config, resolution };
  };

  // Refreshes run one at a time, so events never see a half-updated state.
  const refresh = (): Promise<RelayChange> => {
    const next = chain.then(doRefresh).then((change) => {
      if (!closed) cb(change);
      return change;
    });
    chain = next.catch(() => {});
    return next;
  };

  const ready = (async () => {
    prev = await readRelayConfig(env);
    const resolution = await resolveSkills({ env, checkout, isolated: opts.isolated });
    if (!closed) arm(await targetsFor(env, prev, resolution, checkout));
  })();
  chain = ready.catch(() => {});

  return {
    ready,
    refresh,
    watched: () => armed.map((t) => t.path),
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      for (const w of watchers) w.close();
      watchers = [];
    },
  };
}
