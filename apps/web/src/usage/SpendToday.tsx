import { useSpendToday } from "./data.ts";
import { formatUsd } from "./math.ts";

/**
 * The sidebar footer's "$14.20 today": the same number as the Usage page's Today headline (both
 * read `useSpendToday`). Nothing until the engine reports, and nothing while a price is missing:
 * the Usage page says which one ("unknown", never $0), and the footer doesn't repeat it.
 */
export function SpendToday({ className }: { className?: string | undefined }) {
  const today = useSpendToday();
  if (today === undefined || today === null) return null;
  return <span className={className}>{formatUsd(today)} today</span>;
}
