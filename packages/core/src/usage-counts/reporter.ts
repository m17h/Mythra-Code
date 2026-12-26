// Sends the anonymous usage counts (decisions/0023): once a UTC day, a report for each earlier day the app
// was used. The turns come from the `turns` table, so nothing is counted twice. The server keeps one
// report per install and day, and a failed one is sent again the next day, for 7 days. A pass is upkeep:
// nothing waits for it, and what goes wrong is only logged.
import { randomUUID } from "node:crypto";
import { OTHER_MODEL, USAGE_DAYS_KEPT, UsageReport } from "@mythra/protocol/usage-report";
import type { EngineCore } from "../engine/core.ts";
import { type Periodic, periodic } from "../engine/periodic.ts";
import { loadSettings } from "../engine/rows.ts";
import { sharesUsageCounts, stopCounting } from "./switch.ts";

/** What the engine process gives the reports. An engine without it (a dev build's) sends none. */
export interface UsageCountsPort {
  /** `DO_NOT_TRACK` is set: as if the switch were off. */
  blocked: boolean;
  app: Pick<UsageReport, "version" | "channel" | "os" | "osVersion" | "arch">;
  /** A window is connected. */
  inUse(): boolean;
  /** The public ID of the model a turn ran on, or `OTHER_MODEL`. */
  publicModel(provider: string, model: string, at: Date): string;
  /** True once the server has it. */
  send(report: UsageReport, signal: AbortSignal): Promise<boolean>;
}

export const USAGE_COUNTS = { firstAfterMs: 15_000, everyMs: 30 * 60_000 };
const DAY = 24 * 60 * 60_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

type Core = Pick<EngineCore, "store" | "worktreeRoots" | "log"> & {
  ports: Pick<EngineCore["ports"], "clock">;
};

const settingsOf = async (core: Core) =>
  (await loadSettings(core.store, core.worktreeRoots)).settings;

/** One pass. `opened`: the first since the engine started, which the app being opened does. */
async function pass(core: Core, port: UsageCountsPort, opened: boolean, signal: AbortSignal) {
  const { store } = core;
  const now = core.ports.clock.now();
  const [today, oldest] = [dayOf(now), dayOf(now - USAGE_DAYS_KEPT * DAY)];
  const settings = await settingsOf(core);
  if (port.blocked || !sharesUsageCounts(settings)) {
    await store.transact({ writes: stopCounting });
    return;
  }

  const at = new Date(now).toISOString();
  await store.transact({
    writes: [
      {
        // A clock that was ahead doesn't hold the counting back.
        sql: `INSERT INTO usage_install (id, install_id, since) VALUES (1, :id, :at)
              ON CONFLICT (id) DO UPDATE SET since = min(coalesce(since, :at), :at)`,
        params: { id: randomUUID(), at },
      },
      { sql: "DELETE FROM usage_days WHERE day < ? OR day > ?", params: [oldest, today] },
      ...(opened || port.inUse()
        ? [
            {
              sql: `INSERT INTO usage_days (day, version) VALUES (?, ?)
                    ON CONFLICT (day) DO UPDATE SET version = excluded.version`,
              params: [today, port.app.version],
            },
          ]
        : []),
      {
        // Agents can work with no window open.
        sql: `INSERT INTO usage_days (day, version)
              SELECT DISTINCT substr(started_at, 1, 10), :version FROM turns
              WHERE started_at >= max(:oldest, (SELECT since FROM usage_install)) AND started_at <= :at
                AND delivery <> 'notSent'
              ON CONFLICT (day) DO NOTHING`,
        params: { version: port.app.version, oldest, at },
      },
    ],
  });

  const install = await store.get<{ install_id: string; tried_day: string | null }>(
    "SELECT install_id, tried_day FROM usage_install",
  );
  // Nothing goes before a new user has been through the setup, or left it: it tells them about this.
  if (!install || install.tried_day === today || settings.onboarding?.state === "active") return;
  const due = await store.all<{ day: string; version: string }>(
    "SELECT day, version FROM usage_days WHERE sent = 0 AND day < ? ORDER BY day",
    [today],
  );
  if (!due.length) return;
  await store.transact({
    writes: [{ sql: "UPDATE usage_install SET tried_day = ?", params: [today] }],
  });
  for (const { day, version } of due) {
    const turns = await turnsOn(core, port, day);
    const report = UsageReport.parse({
      installId: install.install_id,
      day,
      ...port.app,
      version,
      turns,
    });
    // Turned off meanwhile: this one doesn't go either.
    if (signal.aborted || !sharesUsageCounts(await settingsOf(core))) return;
    if (!(await port.send(report, signal))) continue;
    await store.transact({
      writes: [{ sql: "UPDATE usage_days SET sent = 1 WHERE day = ?", params: [day] }],
    });
  }
}

/** The turns that ran that day, by provider and public model, the most used first. */
async function turnsOn(core: Core, port: UsageCountsPort, day: string) {
  const rows = await core.store.all<{ provider: string; model: string; n: number }>(
    `SELECT json_extract(doc, '$.binding.provider') AS provider,
            json_extract(doc, '$.binding.model') AS model, count(*) AS n
     FROM turns
     WHERE started_at >= max(:day, (SELECT since FROM usage_install)) AND started_at < :end
       AND delivery <> 'notSent'
     GROUP BY 1, 2`,
    { day, end: dayOf(Date.parse(day) + DAY) },
  );
  const counts = new Map<string, { provider: string; model: string; count: number }>();
  for (const { provider, model, n } of rows) {
    const id = port.publicModel(provider, model, new Date(day)) || OTHER_MODEL;
    const key = `${provider} ${id}`;
    const at = counts.get(key) ?? { provider, model: id, count: 0 };
    counts.set(key, { ...at, count: at.count + n });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 100);
}

/** An engine that stops doesn't wait for the server. */
export function scheduleUsageCounts(core: Core, port: UsageCountsPort): Periodic {
  const closing = new AbortController();
  let opened = true;
  const passes = periodic(core, "usage counts", USAGE_COUNTS, async () => {
    await pass(core, port, opened, closing.signal);
    opened = false;
  });
  return {
    stop() {
      closing.abort();
      return passes.stop();
    },
  };
}
