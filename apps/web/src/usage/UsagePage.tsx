import { useMemo } from "react";
import { useProviders } from "../data/hooks.ts";
import { useCapability, useRefreshCredits, useRefreshLimits, useUsage } from "./data.ts";
import { UsageHistorySection } from "./history/UsageHistory.tsx";
import { PlanRow } from "./PlanRow.tsx";
import styles from "./Usage.module.css";

/**
 * Usage (product.md §2.17, M3.36, M3.37): first a compact box with each plan's limits, the credits
 * left on a key and the spending limit closest to its end, one aligned line per window; then the
 * usage history (decisions/0012), the page's main part, which a billing filter splits into plan use
 * and money spent on API keys. Spending limits are set in Settings › Providers. Opening the page
 * asks the engine to read limits a minute old again. Everything here is what the engine reports.
 */
export function UsagePage() {
  const supported = useCapability("usage");
  const usage = useUsage();
  const { providers } = useProviders();
  const providerList = useMemo(() => [...providers.values()], [providers]);
  useRefreshCredits(providerList);
  useRefreshLimits();

  return (
    <div className={styles.scroll}>
      <div className={styles.page} data-flip="page" data-flip-x="center">
        <h1 className={styles.title}>Usage</h1>
        <p className={styles.sub}>
          How close your plans are to their limits, and what your AI tools on this computer used.
        </p>
        {supported === false ? (
          <p className={styles.lead}>This engine doesn't report usage yet.</p>
        ) : (
          <>
            <PlanRow
              providers={providerList}
              limits={usage.limits}
              credits={usage.credits}
              budgets={usage.budgets}
            />
            <UsageHistorySection />
          </>
        )}
      </div>
    </div>
  );
}
