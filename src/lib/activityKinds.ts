export const ACTIVITY_KINDS = [
  "approval", "question", "unknown", "paused", "failed", "delivery",
  "starting", "working", "waiting", "review", "completed", "stopped",
] as const;
export type ActivityKind = typeof ACTIVITY_KINDS[number];

interface Sortable { kind: ActivityKind; thread: { updatedAt: number } }
export function activityOrder(a: Sortable, b: Sortable): number {
  return ACTIVITY_KINDS.indexOf(a.kind) - ACTIVITY_KINDS.indexOf(b.kind) || b.thread.updatedAt - a.thread.updatedAt;
}
