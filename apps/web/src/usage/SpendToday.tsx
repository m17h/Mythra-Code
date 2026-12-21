import { useSpendToday } from "./data.ts";
import { formatUsd } from "./math.ts";

/**
 * The sidebar footer's "$14.20 today": what Mythra's runs billed by the token spent today
 * (`useSpendToday`). Nothing until the engine reports, and nothing while a price is missing: the
 * footer never shows a guess, and never $0 for an unknown price.
 */
export function SpendToday({ className }: { className?: string | undefined }) {
  const today = useSpendToday();
  if (today === undefined || today === null) return null;
  return <span className={className}>{formatUsd(today)} today</span>;
}
