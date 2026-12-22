// The sizes the engine has measured, and what they add up to (M4.6). Pure: what's due to be measured
// again and what a worktree usually takes have table tests, not timers.
import type { DiskUsage } from "@mythra/protocol";

export interface Size {
  bytes: number;
  /** False when the count stopped at its limit: it's at least this much. */
  complete: boolean;
  /** When it was measured, on the engine's clock. */
  at: number;
}

/** Kept in the database (`meta`), so a restart shows the last sizes at once. */
export interface Sizes {
  /** By checkout id. */
  worktrees: Record<string, Size>;
  /** By project id: the snapshots only Mythra keeps in its repository. */
  snapshots: Record<string, Size>;
  copies: Size | null;
  /** By project id: a worktree's usual size, kept after the last one goes. */
  typical: Record<string, number>;
  freeBytes: number | null;
  /** When the last measurement ended. */
  measuredAt: number | null;
}

export const NO_SIZES: Sizes = {
  worktrees: {},
  snapshots: {},
  copies: null,
  typical: {},
  freeBytes: null,
  measuredAt: null,
};

/** One worktree Mythra made that's still there. */
export interface Measured {
  id: string;
  projectId: string;
  /** When a thread in it last changed, on the same clock. */
  changedAt: number;
}

const MINUTE = 60_000;
/** A folder something happened in is counted again after this long, and any folder after a day. */
export const MEASURE_AGAIN = {
  worktree: { changedMs: 10 * MINUTE, anywayMs: 24 * 60 * MINUTE },
  /** Walking a repository's objects costs more than a folder, and snapshots are small. */
  snapshots: { changedMs: 60 * MINUTE, anywayMs: 24 * 60 * MINUTE },
};

/** Whether a size is too old to go by: never measured, or something may have changed it since. */
export function isDue(
  size: Size | null | undefined,
  changedAt: number,
  now: number,
  after: { changedMs: number; anywayMs: number },
): boolean {
  if (!size) return true;
  return now - size.at >= (changedAt > size.at ? after.changedMs : after.anywayMs);
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const high = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? high : Math.round(((sorted[mid - 1] ?? 0) + high) / 2);
}

/** Forgets folders that are gone, and works out each project's usual size from those that are left. */
export function settle(sizes: Sizes, there: readonly Measured[]): Sizes {
  const worktrees: Sizes["worktrees"] = {};
  const byProject = new Map<string, number[]>();
  for (const w of there) {
    const size = sizes.worktrees[w.id];
    if (!size) continue;
    worktrees[w.id] = size;
    byProject.set(w.projectId, [...(byProject.get(w.projectId) ?? []), size.bytes]);
  }
  const typical = { ...sizes.typical };
  for (const [id, bytes] of byProject) typical[id] = median(bytes) ?? 0;
  return { ...sizes, worktrees, typical };
}

const sum = (sizes: readonly Size[]) => sizes.reduce((n, s) => n + s.bytes, 0);

export function usageOf(
  sizes: Sizes,
  there: readonly Measured[],
  measuring: boolean,
): Omit<DiskUsage, "typical"> & { typical: { projectId: string; bytes: number }[] } {
  const known = there.flatMap((w) => sizes.worktrees[w.id] ?? []);
  const snapshots = Object.values(sizes.snapshots);
  const all = [...known, ...snapshots, ...(sizes.copies ? [sizes.copies] : [])];
  return {
    worktrees: { count: there.length, bytes: sum(known) },
    copies: { bytes: sizes.copies?.bytes ?? 0 },
    snapshots: { bytes: sum(snapshots) },
    unmeasured: there.length - known.length,
    atLeast: all.some((s) => !s.complete),
    typical: Object.entries(sizes.typical).map(([projectId, bytes]) => ({ projectId, bytes })),
    typicalBytes: median(Object.values(sizes.typical)),
    freeBytes: sizes.freeBytes,
    measuring,
    measuredAt: sizes.measuredAt === null ? null : new Date(sizes.measuredAt).toISOString(),
  };
}
