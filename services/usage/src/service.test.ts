// The server's promises (decisions/0023): it takes only the report's exact shape, a retry replaces the day it
// was about, and nobody sees the dashboard without the password.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeEach, expect, it } from "vitest";
import { addDays, type Database, dayOf, readStats, type Statement } from "./db.ts";
import service from "./index.ts";

interface Bound extends Statement {
  sql: string;
  values: SQLInputValue[];
}
const statement = (sql: string, values: SQLInputValue[] = []): Bound => ({
  sql,
  values,
  bind: (...v) => statement(sql, v),
});

/** D1 as the service uses it, over a database in memory. */
function database() {
  const db = new DatabaseSync(":memory:");
  const schema = join(import.meta.dirname, "..", "migrations", "0001_reports.sql");
  db.exec(readFileSync(schema, "utf8"));
  const d1: Database = {
    prepare: (sql) => statement(sql),
    batch: async (all) =>
      (all as Bound[]).map(({ sql, values }) => ({ results: db.prepare(sql).all(...values) })),
  };
  return { db, d1 };
}

let { db, d1 } = database();
beforeEach(() => {
  ({ db, d1 } = database());
});

const PASSWORD = "correct horse";
const yesterday = () => addDays(dayOf(Date.now()), -1);
const report = (o: object = {}) => ({
  installId: "00000000-0000-4000-8000-000000000001",
  day: yesterday(),
  version: "2.0.0",
  channel: "stable",
  os: "windows",
  osVersion: 11,
  arch: "x64",
  turns: [{ provider: "claude", model: "claude-opus-5-6", count: 14 }],
  ...o,
});
const call = (path: string, init: RequestInit = {}) =>
  service.fetch(new Request(`https://usage.test${path}`, init), {
    DB: d1,
    DASHBOARD_PASSWORD: PASSWORD,
  });
const post = async (body: unknown) =>
  (await call("/v1/report", { method: "POST", body: JSON.stringify(body) })).status;
const auth = (password: string, headers: Record<string, string> = {}) => ({
  headers: { ...headers, authorization: `Basic ${btoa(`me:${password}`)}` },
});
const rows = (table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n;

it("keeps one report per install and day, the last one sent", async () => {
  expect(await post(report())).toBe(204);
  expect(await post(report())).toBe(204);
  const other = { provider: "codex", model: "gpt-6-sol", count: 3 };
  expect(await post(report({ turns: [other] }))).toBe(204);
  expect(rows("reports")).toBe(1);
  expect(db.prepare("SELECT provider, model, turns FROM report_turns").all()).toEqual([
    { provider: "codex", model: "gpt-6-sol", turns: 3 },
  ]);

  await post(
    report({ installId: "00000000-0000-4000-8000-000000000002", day: addDays(yesterday(), -1) }),
  );
  const res = await call("/api/stats?days=2", auth(PASSWORD));
  const [from, until] = [addDays(yesterday(), -1), yesterday()];
  expect(await res.json()).toEqual({
    from,
    until,
    days: 2,
    users: { day: 1, week: 2, month: 2, range: 2, ever: 2 },
    turns: 17,
    activeDays: 2,
    activeDaysPerUser: 1,
    turnsPerActiveDay: 8.5,
    daily: [
      { day: from, users: 1, turns: 14 },
      { day: until, users: 1, turns: 3 },
    ],
    weekly: expect.any(Array),
    monthly: expect.any(Array),
    frequency: [{ days: 1, users: 2 }],
    versions: [{ version: "2.0.0", channel: "stable", users: 2 }],
    systems: [{ os: "windows", osVersion: 11, users: 2 }],
    processors: [{ arch: "x64", users: 2 }],
    models: [
      { provider: "claude", model: "claude-opus-5-6", turns: 14, users: 1 },
      { provider: "codex", model: "gpt-6-sol", turns: 3, users: 1 },
    ],
  });
});

it("refuses anything but the exact shape", async () => {
  expect(await post(report({ email: "a@example.com" }))).toBe(400);
  expect(await post(report({ installId: "my-pc" }))).toBe(400);
  expect(await post(report({ day: addDays(yesterday(), -30) }))).toBe(400);
  expect(await post(report({ pad: "x".repeat(40_000) }))).toBe(413);
  expect((await call("/v1/report", { method: "POST", body: "{" })).status).toBe(400);
  expect((await call("/v1/report")).status).toBe(405);
  expect(rows("reports")).toBe(0);
});

it("shows the dashboard only with the password", async () => {
  await post(report());
  expect((await call("/")).status).toBe(401);
  expect((await call("/", auth("wrong"))).status).toBe(401);
  const bare = new Request("https://usage.test/", auth(""));
  expect((await service.fetch(bare, { DB: d1 })).status).toBe(401);
  const res = await call("/", auth(PASSWORD));
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("claude-opus-5-6");
});

it("gives the JSON only with the password, and only the app's own windows may read it", async () => {
  expect((await call("/api/stats")).status).toBe(401);
  expect((await call("/api/stats", auth("wrong"))).status).toBe(401);
  for (const days of ["0", "401", "-3", "ten", "1.5", ""])
    expect((await call(`/api/stats?days=${days}`, auth(PASSWORD))).status).toBe(400);
  const { daily } = (await (await call("/api/stats", auth(PASSWORD))).json()) as { daily: [] };
  expect(daily).toHaveLength(90);

  const allowed = async (origin: string, init: RequestInit) =>
    (await call("/api/stats", init)).headers.get("access-control-allow-origin") === origin;
  for (const origin of ["http://tauri.localhost", "tauri://localhost"]) {
    expect(await allowed(origin, auth(PASSWORD, { origin }))).toBe(true);
    expect(await allowed(origin, { method: "OPTIONS", headers: { origin } })).toBe(true);
  }
  const res = await call("/api/stats", auth(PASSWORD, { origin: "https://example.com" }));
  expect(res.headers.get("access-control-allow-origin")).toBeNull();
});

it("counts whole weeks and months, also over a new year", async () => {
  const day = (d: string, id: number) =>
    db
      .prepare("INSERT INTO reports VALUES (?, ?, '2.0.0', 'stable', 'macos', 26, 'arm64')")
      .run(`user-${id}`, d);
  // 2026-12-28 is a Monday.
  for (const [d, id] of [
    ["2026-12-27", 1],
    ["2026-12-28", 1],
    ["2027-01-01", 1],
    ["2027-01-02", 2],
  ])
    day(d as string, id as number);
  const stats = await readStats(d1, Date.parse("2027-01-04T09:00:00Z"), { days: 3 });
  expect([stats.from, stats.until]).toEqual(["2027-01-01", "2027-01-03"]);
  expect(stats.weekly).toEqual([{ week: "2026-12-28", users: 2 }]);
  expect(stats.monthly).toEqual([{ month: "2027-01", users: 2 }]);
  const page = await readStats(d1, Date.parse("2027-01-04T09:00:00Z"), {
    days: 30,
    weeks: 2,
    months: 2,
  });
  expect(page.weekly).toEqual([
    { week: "2026-12-21", users: 1 },
    { week: "2026-12-28", users: 2 },
  ]);
  expect(page.monthly).toEqual([
    { month: "2026-12", users: 1 },
    { month: "2027-01", users: 2 },
  ]);
});
