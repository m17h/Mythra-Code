import { useSpendToday } from "./data.ts";
import { formatUsd } from "./math.ts";

/**
 * The sidebar footer's "$14.20 today": the same number as the Usage page's Today headline (both
 * read `useSpendToday`). Nothing until the engine reports; "unknown" when a price is missing.
 */
export function SpendToday({ className }: { className?: string | undefined }) {
  const today = useSpendToday();
  if (today === undefined) return null;
  return <span className={className}>{formatUsd(today)} today</span>;
}
