// Whether more worktrees fit the user's disk budget (M4.6, product.md §2.8). The engine asks before
// it makes a sub-agent's worktree, and every client before it starts another attempt or a batch, so
// both decide it here.

/** What this reads of a `DiskUsage`: a client's tolerant copy fits too. */
interface Usage {
  worktrees: { bytes: number };
  copies: { bytes: number };
  snapshots: { bytes: number };
  unmeasured: number;
  typical: readonly { projectId: string; bytes: number }[];
  typicalBytes: number | null;
}

/** Everything Mythra made, as far as it has been measured. */
export const diskTotal = (u: Pick<Usage, "worktrees" | "copies" | "snapshots">): number =>
  u.worktrees.bytes + u.copies.bytes + u.snapshots.bytes;

/** "940 B", "12 KB", "3.4 MB", "14.8 GB", "319 GB". */
export function bytesText(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  // One decimal where it tells two sizes apart: under 10 MB, and under 100 from gigabytes up.
  const digits = i > 0 && n < (i === 1 ? 10 : 100) ? 1 : 0;
  return `${Number(n.toFixed(digits))} ${units[i]}`;
}

export interface OverBudget {
  /** `over`: it's reached already. `wouldBe`: this start would go over it. */
  kind: "over" | "wouldBe";
  used: number;
  budget: number;
  /** What the new worktrees should take; null when no worktree has been measured to go by. */
  adds: number | null;
}

/**
 * Why `count` more worktrees in a project don't fit the budget, or null when they do (or there's no
 * budget). What one takes is a guess from the project's other worktrees, else from any project's.
 */
export function overDiskBudget(
  usage: Usage,
  budget: number | undefined,
  more: { projectId: string; count: number },
): OverBudget | null {
  if (budget === undefined) return null;
  // A worktree nobody measured yet (one a batch just started) counts at the usual size.
  const used = diskTotal(usage) + (usage.typicalBytes ?? 0) * usage.unmeasured;
  const each =
    usage.typical.find((t) => t.projectId === more.projectId)?.bytes ?? usage.typicalBytes;
  const adds = each === null ? null : each * more.count;
  if (used >= budget) return { kind: "over", used, budget, adds };
  return adds !== null && used + adds > budget ? { kind: "wouldBe", used, budget, adds } : null;
}

/** The same said in a sentence, for an agent's refusal and a client's warning. */
export function overBudgetText(o: OverBudget): string {
  const used = `Mythra's worktrees already take about ${bytesText(o.used)} of the ${bytesText(o.budget)} disk budget.`;
  if (o.kind === "over" || o.adds === null) return used;
  return `This would take about ${bytesText(o.adds)} more: Mythra's worktrees take about ${bytesText(o.used)} of the ${bytesText(o.budget)} disk budget.`;
}
