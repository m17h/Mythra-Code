import type { EntityOf } from "@mythra/client";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

type Thread = EntityOf<"thread">;
type DeskEntry = EntityOf<"deskEntry">;

const WORKING = new Set(["starting", "running", "stopping", "checking", "waitingChildren"]);

/**
 * A sidebar row's glyph, from what the engine reports: the thread's activity and its own Desk
 * entries (the sidebar never infers a state from a timer). Needs-you outranks everything, then
 * work in progress, then what finished: failed checks, then ready to review. Sub-agent entries
 * never reach here (decisions/0006); useDeskByThread drops them.
 */
export function threadGlyph(thread: Thread, desk: readonly DeskEntry[] = []): GlyphKind | null {
  if (thread.activity === "waitingOnYou" || desk.some((e) => e.bucket === 1)) return "needs";
  if (WORKING.has(thread.activity) || desk.some((e) => e.kind === "running")) return "working";
  if (thread.activity === "queued") return "queued";
  if (desk.some((e) => e.bucket === 2)) return "failed";
  if (desk.some((e) => e.bucket === 3)) return "review";
  return null;
}

const MINUTE = 60_000;

/** A coarse age ("now", "4m", "2h", "3d", "5w"), updated once a minute for every row together. */
export function age(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const m = Math.floor(Math.max(0, now - t) / MINUTE);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return d < 7 ? `${d}d` : `${Math.floor(d / 7)}w`;
}

/** Sidebar order: top-level threads only (a sub-agent nests only while you view it), newest activity first. */
export function sidebarThreads(threads: readonly Thread[]): Thread[] {
  return threads
    .filter((t) => t.lineage.kind !== "child")
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

export const NOWHERE: ReadonlySet<string> = new Set();

/** A list's rows without the threads that are up in the sidebar's inbox meanwhile. */
export const inPlace = (rows: Thread[], elsewhere: ReadonlySet<string>): Thread[] =>
  elsewhere.size === 0 ? rows : rows.filter((t) => !elsewhere.has(t.id));

/** Two letters for a project's tile: "mythra-code" → "mc", "agent relay" → "ar", "web" → "we". */
export function initials(name: string): string {
  const words = name.split(/[\s\-_.]+/).filter(Boolean);
  const two = words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : name.slice(0, 2);
  return two.toLowerCase();
}

/** The projects whose Desk entries differ between two Desks: entries keep their object until they change. */
export function deskMoved(before: readonly DeskEntry[], after: readonly DeskEntry[]): Set<string> {
  const old = new Set(before);
  const now = new Set(after);
  const moved = new Set<string>();
  for (const e of before) if (!now.has(e)) moved.add(e.projectId);
  for (const e of after) if (!old.has(e)) moved.add(e.projectId);
  return moved;
}
