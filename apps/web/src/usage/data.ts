// What the Usage page reads from the engine: the `usage` topic (summary, budgets, provider-reported
// limits and credits), the credits a key reports, the engine's capabilities, and thread titles for
// the history's breakdown. Settings › Providers reads the budgets from here too. Nothing here
// guesses a value.
import { type EntityOf, selectConnection, selectUsage } from "@mythra/client";
import type { EngineCapability } from "@mythra/protocol";
import { useEffect, useMemo, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { spentUsd } from "./math.ts";

/** The `usage` topic, opened while a caller is mounted. */
export function useUsage() {
  const client = useClient();
  useEffect(() => client.subscribe("usage").unsubscribe, [client]);
  return useSelector(selectUsage);
}

/**
 * Today's API-key spend: the sidebar's "Usage · $14.20 today" reads this one number. Undefined
 * until the engine reports, null when a price is unknown.
 */
export function useSpendToday(): number | null | undefined {
  const { summary } = useUsage();
  return summary ? spentUsd(summary.today) : undefined;
}

/**
 * Asks the engine to read the credits left on each ready provider key that reports them
 * (`capabilities.credits`), once when the page opens and again if such a provider becomes ready
 * while it is open (M3.34). The answers arrive on the `usage` topic; nothing here polls.
 */
export function useRefreshCredits(providers: readonly EntityOf<"provider">[]): void {
  const client = useClient();
  const allowed = useCanCall("usage.refreshCredits");
  const wanted = providers.some((p) => p.status === "ready" && p.capabilities.credits === true);
  useEffect(() => {
    // A failed ask leaves what the topic shows; the next open asks again.
    if (allowed && wanted) client.call("usage.refreshCredits", {}).catch(() => {});
  }, [client, allowed, wanted]);
}

export function useCapability(name: EngineCapability): boolean | undefined {
  const { phase, hello } = useSelector(selectConnection);
  if (phase !== "ready" || !hello) return undefined;
  return hello.capabilities.includes(name);
}

/**
 * Titles for the threads the history's breakdown names. `threads.list` is a query; one page of 200
 * covers the threads that ran in a month for nearly everyone, and a missing one says so.
 */
export function useThreadTitles(enabled: boolean): ReadonlyMap<string, string> {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const live = useSelector((s) => s.entities.thread);
  const [listed, setListed] = useState<readonly EntityOf<"thread">[]>([]);
  useEffect(() => {
    if (!enabled || connection.phase !== "ready") return;
    let on = true;
    client.call("threads.list", { limit: 200 }).then(
      (page) => on && setListed(Array.isArray(page?.threads) ? page.threads : []),
      () => {},
    );
    return () => {
      on = false;
    };
  }, [client, connection, enabled]);
  return useMemo(() => {
    const m = new Map<string, string>();
    for (const t of listed) m.set(t.id, t.title);
    for (const t of live.values()) m.set(t.id, t.title);
    return m;
  }, [listed, live]);
}
