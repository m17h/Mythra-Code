// The switch of the anonymous usage counts (decisions/0023), on unless the user turned it off.
import type { Settings } from "@mythra/protocol";
import type { Write } from "../store/messages.ts";

export const sharesUsageCounts = (s: Settings) => s.usageCounts?.enabled !== false;

/** Off, what was counted goes, so none of it is sent later either. The install ID stays. */
export const stopCounting: readonly Write[] = [
  { sql: "DELETE FROM usage_days" },
  { sql: "UPDATE usage_install SET since = NULL WHERE since IS NOT NULL" },
];

/** What a change of the switch writes, with the setting itself: on, turns count from then. */
export function switchWrites(before: Settings, after: Settings, at: string): readonly Write[] {
  const on = sharesUsageCounts(after);
  if (on === sharesUsageCounts(before)) return [];
  return on ? [{ sql: "UPDATE usage_install SET since = ?", params: [at] }] : stopCounting;
}
