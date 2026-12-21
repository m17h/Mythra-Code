// What the Usage page reads from the engine: the `usage` topic (summary, budgets, provider-reported
// limits and credits), `usage.query` for a range, the settings revision `limits.set` is guarded by, the runs a
// reached budget holds, and thread titles for the breakdown. Nothing here guesses a value.
import { type EntityOf, selectConnection, selectSettings, selectUsage } from "@mythra/client";
import type { EngineCapability, UsageQuery, UsageRow } from "@mythra/protocol";
import { useEffect, useMemo, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { type Range, spentUsd } from "./math.ts";

/** The `usage` topic, opened while a caller is mounted. */
export function useUsage() {
  const client = useClient();
  useEffect(() => client.subscribe("usage").unsubscribe, [client]);
  return useSelector(selectUsage);
}

/**
 * Today's API-key spend: the sidebar's "Usage · $14.20 today" and the page's headline for Today
 * read this one number. Undefined until the engine reports, null when a price is unknown.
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

export interface QueryState {
  rows: readonly UsageRow[] | null;
  pricingTableDate: string | null;
  error: string | null;
  /** True while a newer answer is on its way; the last one stays on screen. */
  refreshing: boolean;
  retry: () => void;
}

/**
 * `usage.query` for one range and grouping. A query, so it is safe to ask again: it re-asks when
 * the engine publishes new usage (the topic's summary changes) or the connection comes back.
 */
export function useUsageQuery(range: Range, groupBy: UsageQuery["groupBy"]): QueryState {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const { summary } = useUsage();
  const ready = connection.phase === "ready";
  const key = `${range}|${groupBy.join(",")}`;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    key: string;
    rows: readonly UsageRow[] | null;
    pricingTableDate: string | null;
    error: string | null;
    pending: boolean;
  }>({ key, rows: null, pricingTableDate: null, error: null, pending: true });

  // biome-ignore lint/correctness/useExhaustiveDependencies: summary and attempt only trigger a re-ask
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const [r, g] = key.split("|");
    setState((s) => ({ ...s, pending: true }));
    client
      .call("usage.query", {
        range: r as Range,
        groupBy: (g ? g.split(",") : []) as UsageQuery["groupBy"],
      })
      .then(
        (res) => {
          if (!live) return;
          setState({
            key,
            rows: Array.isArray(res?.rows) ? res.rows : [],
            pricingTableDate: res?.pricingTableDate ?? null,
            error: null,
            pending: false,
          });
        },
        (err: unknown) => {
          if (!live) return;
          setState((s) => ({
            ...s,
            error: err instanceof Error ? err.message : String(err),
            pending: false,
          }));
        },
      );
    return () => {
      live = false;
    };
  }, [client, ready, key, summary, attempt]);

  const current = state.key === key;
  return {
    rows: current ? state.rows : null,
    pricingTableDate: state.pricingTableDate,
    error: current ? state.error : null,
    refreshing: state.pending,
    retry: () => setAttempt((n) => n + 1),
  };
}

/** The settings revision: `limits.set` needs it as `expectRev`. */
export function useSettingsRev(): number | undefined {
  const client = useClient();
  useEffect(() => client.subscribe("settings").unsubscribe, [client]);
  return useSelector(selectSettings)?.rev;
}

/** The queue entry a held run is, from its thread's topic (opened while the row is shown). */
export function useQueueEntry(threadId: string | undefined, queueEntryId: string | undefined) {
  const client = useClient();
  useEffect(() => {
    if (!threadId) return;
    return client.subscribe("thread", { threadId: threadId as never }).unsubscribe;
  }, [client, threadId]);
  return useSelector((s) => (queueEntryId ? s.entities.queueEntry.get(queueEntryId) : undefined));
}

/**
 * Titles for the threads the breakdown names. `threads.list` is a query; one page of 200 covers
 * the threads that ran in a month for nearly everyone, and a missing one says so.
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
