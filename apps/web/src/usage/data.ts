// What the Usage page reads from the engine: the `usage` topic (summary, budgets, provider-reported
// limits and credits), the credits a key reports, the engine's capabilities, thread titles for the
// history's breakdown, and whether limits show what's left or what's used. Settings reads the
// budgets and that choice from here too. Nothing here guesses a value.
import { type EntityOf, selectConnection, selectUsage } from "@mythra/client";
import type { EngineCapability } from "@mythra/protocol";
import { useEffect, useMemo, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { useEngineSettings, useSettingsWrite } from "../settings/data.ts";
import { showOf, type UsageShow } from "./shown.ts";

/** The `usage` topic, opened while a caller is mounted. */
export function useUsage() {
  const client = useClient();
  useEffect(() => client.subscribe("usage").unsubscribe, [client]);
  return useSelector(selectUsage);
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

/**
 * Asks the engine to read plan limits again when the Usage page or Settings opens (M3.37). It reads
 * only those a minute old or more; what it kept shows meanwhile, dated. Nothing here polls.
 */
export function useRefreshLimits(active = true): void {
  const client = useClient();
  const allowed = useCanCall("usage.refreshLimits");
  useEffect(() => {
    // An engine before M3.37 refuses it; the topic still shows what it has.
    if (allowed && active) client.call("usage.refreshLimits", {}).catch(() => {});
  }, [client, allowed, active]);
}

/**
 * Whether limits show what's left or what's used (`settings.usage.show`, M3.37; remaining by
 * default), and its setter: the Usage page's toggle and Settings › General change one saved setting.
 */
export function useUsageShow() {
  const { settings } = useEngineSettings();
  const w = useSettingsWrite<UsageShow>(settings);
  const show = w.shown(showOf(settings));
  const set = (v: UsageShow) => {
    if (v !== show) void w.write(v, { usage: { show: v } });
  };
  return { show, set, disabled: w.disabled, error: w.error };
}

/**
 * What the user pinned to the sidebar's Usage row (`settings.usage.pinned`, decisions/0017), and its
 * setter; null unpins. The engine keeps it, so every window shows the same one.
 */
export function useUsagePin() {
  const { settings } = useEngineSettings();
  const w = useSettingsWrite<string | null>(settings);
  const pinned = w.shown(settings?.usage?.pinned ?? null);
  const pin = (id: string | null) => void w.write(id, { usage: { pinned: id } });
  return { pinned, pin, disabled: w.disabled, error: w.error };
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
