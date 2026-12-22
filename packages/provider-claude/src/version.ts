// Claude Code versions: parsing `--version` output, comparing, and the minimum this adapter drives.
// Features are gated on the version the running process reports in its initialize answer, never on
// the file on disk, which the installer retargets in place.
// quirk: CLAUDE-052
//
// The minimum is 2.1.326, the first CLI that reads MCP servers from the initialize request (so the
// `/mcp` bearer token never reaches argv, CLAUDE-049). Every older gate in the registry's table
// (native sub-agent permissions 2.1.267, background-task metadata 2.1.312, `--thinking-display`
// 2.1.322, ...) is below it, so none needs its own check.
// quirk: CLAUDE-053, CLAUDE-038

import type { NewerModels } from "@mythra/protocol";

export const MIN_CLAUDE_VERSION = "2.1.326";

/**
 * Which Claude Code first ran each model released since the minimum. Claude Code lists only the models
 * its own version knows, and refuses a newer one, so an older one's list just lacks them. This only
 * says why: the list itself is always Claude Code's own.
 * quirk: CLAUDE-085
 */
const MODEL_RELEASES: readonly { version: string; models: readonly string[] }[] = [
  { version: "2.1.354", models: ["Opus 5.6", "Sonnet 5.6"] },
];

/** The released models `version` is too old for, and the first version with all of them. */
export function newerModels(version: string): NewerModels | undefined {
  const missing = MODEL_RELEASES.filter((r) => compareVersions(version, r.version) < 0);
  const last = missing
    .map((r) => r.version)
    .sort(compareVersions)
    .at(-1);
  if (!last) return undefined;
  return { models: missing.flatMap((r) => r.models), version: last, update: "claude update" };
}

export type Version = readonly [number, number, number];

/** `2.1.346 (Claude Code)` → `2.1.346`. Banner text and anything without X.Y.Z → null. */
export function parseVersion(text: string): string | null {
  const m = text.match(/(?:^|\s)(\d+)\.(\d+)\.(\d+)(?:\s|$|-|\+)/m);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

function triple(v: string): Version | null {
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative when a < b. An unparseable version sorts below everything (fails closed). */
export function compareVersions(a: string, b: string): number {
  const x = triple(a);
  const y = triple(b);
  if (!x) return y ? -1 : 0;
  if (!y) return 1;
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function isSupportedVersion(v: string | undefined | null): boolean {
  return !!v && compareVersions(v, MIN_CLAUDE_VERSION) >= 0;
}

/**
 * An outdated CLI given a newer flag exits before reading anything, saying `error: unknown option`
 * on stderr. Only that exact symptom is blamed on the version.
 * quirk: CLAUDE-061
 */
export function outdatedCliMessage(stderrTail: string): string | null {
  return /error: unknown option/i.test(stderrTail)
    ? "Claude Code is out of date. Update it and try again."
    : null;
}
