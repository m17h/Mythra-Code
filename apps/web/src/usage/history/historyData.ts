// What the usage history reads (decisions/0012): `usage.history` for the chosen range, asked again
// when the engine's scan reports new rows (the `usage` topic's `history` status) or the connection
// comes back. The last answer stays on screen, dimmed, while a newer one is on its way.
import { type CallResult, selectConnection } from "@mythra/client";
import type {
  UsageHistoryBilling,
  UsageHistoryGrouping,
  UsageHistoryPreset,
  UsageHistoryQuery,
} from "@mythra/protocol";
import { useEffect, useState } from "react";
import { useClient, useSelector } from "../../data/hooks.ts";
import { useUsage } from "../data.ts";

export type Stack = "kind" | "provider";

/** The history as the client reads it: an enum value from a newer engine reads as "unknown". */
export type History = CallResult<"usage.history">;
export type HistoryBucket = History["buckets"][number];
export type HistoryAmount = History["total"];
export type HistorySource = History["sources"][number];
export type HistoryGrouping = History["groupBy"];

/** What the history shows, kept between visits. */
export interface HistoryView {
  range: UsageHistoryPreset | "custom";
  /** The custom range, local `YYYY-MM-DD` days, both included. */
  from: string;
  to: string;
  groupBy: UsageHistoryGrouping;
  /** Everything, plan use, or what API keys were billed (M3.36). */
  billing: UsageHistoryBilling;
  stack: Stack;
}

const KEY = "mythra.usage.history";
const PRESETS: readonly UsageHistoryPreset[] = [
  "today",
  "7d",
  "30d",
  "90d",
  "month",
  "lastMonth",
  "year",
  "all",
];

const day = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function defaultView(now = new Date()): HistoryView {
  const from = new Date(now);
  from.setDate(from.getDate() - 29);
  return {
    range: "30d",
    from: day(from),
    to: day(now),
    groupBy: "day",
    billing: "all",
    stack: "kind",
  };
}

export function savedView(): HistoryView {
  const base = defaultView();
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<HistoryView> | null;
    if (!v) return base;
    const isDay = (s: unknown): s is string =>
      typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
    return {
      range:
        v.range === "custom" || PRESETS.includes(v.range as never)
          ? (v.range ?? base.range)
          : base.range,
      from: isDay(v.from) ? v.from : base.from,
      to: isDay(v.to) ? v.to : base.to,
      groupBy: v.groupBy === "week" || v.groupBy === "month" ? v.groupBy : "day",
      billing: v.billing === "subscription" || v.billing === "apiKey" ? v.billing : "all",
      stack: v.stack === "provider" ? "provider" : "kind",
    };
  } catch {
    return base;
  }
}

export function saveView(v: HistoryView): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {}
}

/** The query for a view, or null while its custom range is unfinished or backwards. */
export function queryOf(v: HistoryView, timeZone: string): UsageHistoryQuery | null {
  const { groupBy, billing } = v;
  if (v.range !== "custom") return { range: { preset: v.range }, groupBy, billing, timeZone };
  if (!v.from || !v.to || v.from > v.to) return null;
  return { range: { from: v.from, to: v.to }, groupBy, billing, timeZone };
}

export interface HistoryState {
  data: History | null;
  error: string | null;
  /** True while a newer answer is on its way; the last one stays on screen. */
  refreshing: boolean;
  retry: () => void;
}

export function useUsageHistory(query: UsageHistoryQuery | null): HistoryState {
  const client = useClient();
  const ready = useSelector(selectConnection).phase === "ready";
  const { history } = useUsage();
  // The scan's results: a new answer is worth asking for when these change.
  const scanned = `${history?.scannedAt ?? ""}|${history?.requests ?? 0}`;
  const key = query ? JSON.stringify(query) : "";
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    data: History | null;
    error: string | null;
    pending: boolean;
  }>({ data: null, error: null, pending: true });

  // biome-ignore lint/correctness/useExhaustiveDependencies: scanned and attempt only trigger a re-ask
  useEffect(() => {
    if (!ready || !key) return;
    let live = true;
    setState((s) => ({ ...s, pending: true }));
    client.call("usage.history", JSON.parse(key) as UsageHistoryQuery).then(
      (data) => live && setState({ data: data ?? null, error: null, pending: false }),
      (err: unknown) =>
        live &&
        setState((s) => ({
          ...s,
          error: err instanceof Error ? err.message : String(err),
          pending: false,
        })),
    );
    return () => {
      live = false;
    };
  }, [client, ready, key, scanned, attempt]);

  return {
    data: state.data,
    error: state.error,
    refreshing: state.pending,
    retry: () => setAttempt((n) => n + 1),
  };
}
