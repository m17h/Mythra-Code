// What the service uses of Cloudflare's D1, and its two sides: saving a report and reading the numbers.
import type { UsageReport } from "@mythra/protocol/usage-report";

export interface Statement {
  bind(...values: (string | number)[]): Statement;
}
export interface Database {
  prepare(sql: string): Statement;
  /** All of them in one transaction. */
  batch(statements: Statement[]): Promise<{ results: unknown[] }[]>;
}

const DAY = 24 * 60 * 60_000;
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => dayOf(Date.parse(day) + n * DAY);

/** Replaces what this install sent for that day, so a retry never counts twice. */
export async function saveReport(db: Database, r: UsageReport): Promise<void> {
  // One row per model, should a report name one twice.
  const turns = new Map<string, UsageReport["turns"][number]>();
  for (const t of r.turns) turns.set(`${t.provider} ${t.model}`, t);
  await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO reports (install_id, day, version, channel, os, os_version, arch)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(r.installId, r.day, r.version, r.channel, r.os, r.osVersion, r.arch),
    db
      .prepare("DELETE FROM report_turns WHERE install_id = ? AND day = ?")
      .bind(r.installId, r.day),
    ...[...turns.values()].map((t) =>
      db
        .prepare(
          `INSERT INTO report_turns (install_id, day, provider, model, turns) VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(r.installId, r.day, t.provider, t.model, t.count),
    ),
  ]);
}

/** Everything the dashboard shows, and word for word what `GET /api/stats` answers (README.md). */
export interface Stats {
  /** The range, both days included. It ends on the last finished UTC day: today's reports come tomorrow. */
  from: string;
  until: string;
  days: number;
  /** `day`, `week` and `month` are the 1, 7 and 30 days up to `until`, whatever the range. */
  users: { day: number; week: number; month: number; range: number; ever: number };
  /** Over the range. An active day is one user on one day. */
  turns: number;
  activeDays: number;
  activeDaysPerUser: number;
  turnsPerActiveDay: number;
  daily: { day: string; users: number; turns: number }[];
  /** Whole weeks, by their Monday, and whole months; the last of each is still going. */
  weekly: { week: string; users: number }[];
  monthly: { month: string; users: number }[];
  /** How many users were there on 1, 2, 3… days of the range. */
  frequency: { days: number; users: number }[];
  /** Users in the range, by what their latest report says. */
  versions: { version: string; channel: string; users: number }[];
  systems: { os: string; osVersion: number; users: number }[];
  processors: { arch: string; users: number }[];
  models: { provider: string; model: string; turns: number; users: number }[];
}

/** `weeks` and `months`: how many of them, instead of as many as the range touches. */
export interface Range {
  days: number;
  weeks?: number;
  months?: number;
}

const mondayOf = (day: string) => addDays(day, -((new Date(day).getUTCDay() + 6) % 7));
const addMonths = (month: string, n: number) =>
  dayOf(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1)).slice(0, 7);
const ratio = (n: number, of: number) => (of ? Math.round((n / of) * 100) / 100 : 0);

const LATEST = `SELECT install_id, version, channel, os, os_version, arch, max(day)
                FROM reports WHERE day BETWEEN ? AND ? GROUP BY install_id`;

export async function readStats(db: Database, now: number, range: Range): Promise<Stats> {
  const until = addDays(dayOf(now), -1);
  const from = addDays(until, 1 - range.days);
  const week =
    range.weeks === undefined ? mondayOf(from) : addDays(mondayOf(until), -7 * (range.weeks - 1));
  const month =
    range.months === undefined
      ? from.slice(0, 7)
      : addMonths(until.slice(0, 7), -(range.months - 1));

  const since = (sql: string, first: string) => db.prepare(sql).bind(first, until);
  const users = "SELECT count(DISTINCT install_id) AS n FROM reports WHERE day BETWEEN ? AND ?";
  const by = (columns: string) =>
    `SELECT ${columns}, count(*) AS users FROM (${LATEST}) GROUP BY ${columns}
     ORDER BY users DESC, ${columns}`;
  const per = (what: string) =>
    `SELECT ${what} AS at, count(DISTINCT install_id) AS n FROM reports
     WHERE day BETWEEN ? AND ? GROUP BY 1`;
  const results = await db.batch([
    since(users, until),
    since(users, addDays(until, -6)),
    since(users, addDays(until, -29)),
    since(users, from),
    since(users, "2026-01-01"),
    since(per("day"), from),
    since(per("date(day, 'weekday 0', '-6 days')"), week),
    since(per("substr(day, 1, 7)"), `${month}-01`),
    since(
      "SELECT day AS at, sum(turns) AS n FROM report_turns WHERE day BETWEEN ? AND ? GROUP BY 1",
      from,
    ),
    since(
      `SELECT days, count(*) AS users FROM (SELECT count(*) AS days FROM reports
       WHERE day BETWEEN ? AND ? GROUP BY install_id) GROUP BY 1 ORDER BY 1`,
      from,
    ),
    since(by("version, channel"), from),
    since(by("os, os_version"), from),
    since(by("arch"), from),
    since(
      `SELECT provider, model, sum(turns) AS turns, count(DISTINCT install_id) AS users
       FROM report_turns WHERE day BETWEEN ? AND ? GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2`,
      from,
    ),
  ]);
  const rows = <T>(i: number) => (results[i]?.results ?? []) as T[];
  const one = (i: number) => rows<{ n: number }>(i)[0]?.n ?? 0;
  const counts = (i: number) => {
    const found = new Map(rows<{ at: string; n: number }>(i).map((r) => [r.at, r.n]));
    return (at: string) => found.get(at) ?? 0;
  };
  /** Every step from the first to the last, those nobody was there on too. */
  const steps = (first: string, last: string, next: (at: string) => string) => {
    const all: string[] = [];
    for (let at = first; at <= last; at = next(at)) all.push(at);
    return all;
  };

  const [usersOn, turnsOn, usersInWeek, usersInMonth] = [
    counts(5),
    counts(8),
    counts(6),
    counts(7),
  ];
  const daily = steps(from, until, (d) => addDays(d, 1)).map((day) => ({
    day,
    users: usersOn(day),
    turns: turnsOn(day),
  }));
  const turns = daily.reduce((sum, d) => sum + d.turns, 0);
  const activeDays = daily.reduce((sum, d) => sum + d.users, 0);
  return {
    from,
    until,
    days: range.days,
    users: { day: one(0), week: one(1), month: one(2), range: one(3), ever: one(4) },
    turns,
    activeDays,
    activeDaysPerUser: ratio(activeDays, one(3)),
    turnsPerActiveDay: ratio(turns, activeDays),
    daily,
    weekly: steps(week, until, (d) => addDays(d, 7)).map((w) => ({
      week: w,
      users: usersInWeek(w),
    })),
    monthly: steps(month, until.slice(0, 7), (m) => addMonths(m, 1)).map((m) => ({
      month: m,
      users: usersInMonth(m),
    })),
    frequency: rows(9),
    versions: rows(10),
    systems: rows<{ os: string; os_version: number; users: number }>(11).map((r) => ({
      os: r.os,
      osVersion: r.os_version,
      users: r.users,
    })),
    processors: rows(12),
    models: rows(13),
  };
}
