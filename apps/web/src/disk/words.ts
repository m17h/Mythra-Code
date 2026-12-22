// What the disk budget says (M4.6; screens.md › Inbox, Disk space): the Inbox's line, the cleanup
// list and the budget field, from the sizes the engine reports. Pure, so the words have table tests.
import type { CallResult, EntityOf } from "@mythra/client";
import { bytesText, diskTotal } from "@mythra/protocol";
import { NEAR_PERCENT } from "../usage/shown.ts";

export type DiskUsage = EntityOf<"diskUsage">;
export type Folder = CallResult<"disk.preview">["folders"][number];
export type Cleaned = CallResult<"disk.clean">["result"];

const GB = 1024 ** 3;

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "3.4 GB", or "at least 3.4 GB" while something isn't measured to its end. */
export function usedText(
  u: Pick<DiskUsage, "worktrees" | "copies" | "snapshots" | "unmeasured" | "atLeast">,
) {
  const total = bytesText(diskTotal(u));
  return u.unmeasured > 0 || u.atLeast ? `at least ${total}` : total;
}

export interface DiskLine {
  text: string;
  /** How full the budget is, for its meter; null without one. */
  percent: number | null;
  near: boolean;
  over: boolean;
}

/** The Inbox's line; null while Mythra keeps nothing on disk and there's no budget to show. */
export function diskLine(u: DiskUsage | null, budget: number | undefined): DiskLine | null {
  if (!u) return null;
  const total = diskTotal(u);
  const plain = { percent: null, near: false, over: false };
  if (total === 0 && u.unmeasured === 0 && budget === undefined) return null;
  if (total === 0 && u.measuredAt === null) {
    return { ...plain, text: "Measuring what Mythra's worktrees and snapshots take on disk…" };
  }
  const used = `Mythra's worktrees and snapshots take ${usedText(u)}`;
  if (budget === undefined) return { ...plain, text: `${used} on disk.` };
  const percent = budget > 0 ? (total / budget) * 100 : 100;
  const over = total >= budget;
  return {
    text: over
      ? `${used}, over your ${bytesText(budget)} disk budget.`
      : `${used} of your ${bytesText(budget)} disk budget.`,
    percent,
    near: percent >= NEAR_PERCENT,
    over,
  };
}

const DONE: ReadonlySet<string> = new Set(["landed", "handedOff", "discarded", "archived"]);

const WORK: Record<string, string> = {
  landed: "Landed",
  handedOff: "Handed off",
  discarded: "Discarded",
  archived: "Archived",
  kept: "Kept, not landed",
};

/** What became of a worktree's work, or why it stays: the second half of its row's small line. */
export function folderWords(f: Pick<Folder, "work" | "subagent" | "stays">): string {
  if (f.stays) return f.stays;
  const work = WORK[f.work] ?? "Not finished";
  return f.subagent ? `Sub-agent · ${work}` : work;
}

/** The cleanup list's three parts, each in the engine's order (largest first). */
export function folderGroups(folders: readonly Folder[]) {
  const free = folders.filter((f) => f.stays === null);
  return {
    /** Its work is done with, so it's picked unless the user unpicks it. */
    done: free.filter((f) => DONE.has(f.work)),
    /** Can go, but its thread couldn't go on: only when the user picks it. */
    open: free.filter((f) => !DONE.has(f.work)),
    stays: folders.filter((f) => f.stays !== null),
  };
}

/** "about 2.1 GB", or null while none of them is measured. */
export function freesText(folders: readonly Pick<Folder, "bytes">[]): string | null {
  const known = folders.flatMap((f) => (f.bytes === null ? [] : [f.bytes]));
  return known.length > 0 ? `about ${bytesText(known.reduce((a, b) => a + b, 0))}` : null;
}

/** What a cleanup did, and what stayed with why (the retention inventory, decisions/0010). */
export function cleanedText(r: Cleaned): { text: string; stayed: string[] } {
  const gone = r.inventory.removed.filter((e) => e.kind === "worktree").length;
  const freed = r.freedBytes > 0 ? ` and freed about ${bytesText(r.freedBytes)}` : "";
  const name = (e: Cleaned["inventory"]["kept"][number]) =>
    e.kind === "branch" ? e.label.replace(/^Branch/, "branch") : `“${e.label}”`;
  return {
    text: gone > 0 ? `Removed ${count(gone, "worktree")}${freed}.` : "Nothing was removed.",
    stayed: r.inventory.kept.map((e) => `Kept ${name(e)}${e.detail ? `: ${e.detail}` : "."}`),
  };
}

/** The budget as the field shows it: gigabytes, two decimals at most. */
export const budgetInput = (bytes: number): string => String(Math.round((bytes / GB) * 100) / 100);

/** Reads "20", "1.5", "1,5", "20 GB" or "2 TB". */
export function parseBudget(text: string): { bytes: number } | { error: string } {
  const m = /^(\d+(?:[.,]\d+)?)\s*(gb|tb)?$/i.exec(text.trim());
  const gb = m ? Number(m[1]?.replace(",", ".")) * (m[2]?.toLowerCase() === "tb" ? 1024 : 1) : 0;
  const bytes = Math.round(gb * GB);
  return gb >= 0.01 && Number.isSafeInteger(bytes)
    ? { bytes }
    : { error: "Enter a size in gigabytes, like 20." };
}

export const worktreesText = (n: number): string => count(n, "worktree");
