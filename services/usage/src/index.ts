// The server of the anonymous usage counts (decisions/0023), a Cloudflare Worker with a D1 database.
//   POST /v1/report   one install's counts for one day, in exactly the shape of `UsageReport`
//   GET  /            the dashboard, behind a password (the secret DASHBOARD_PASSWORD)
//   GET  /api/stats   the same numbers as JSON, behind the same password, for MC Analytics
// It reads nothing else of a request, and neither stores nor logs where one came from.
import { USAGE_DAYS_KEPT, UsageReport } from "@mythra/protocol/usage-report";
import { addDays, type Database, dayOf, readStats, saveReport } from "./db.ts";
import { PAGE_RANGE, page } from "./page.ts";

export interface Env {
  DB: Database;
  DASHBOARD_PASSWORD?: string;
}

/** More than the largest report there can be. */
const MAX_BYTES = 32 * 1024;
/** The windows of MC Analytics, Morgan's desktop app, on Windows and macOS. */
const APP_ORIGINS = ["http://tauri.localhost", "tauri://localhost"];
const DEFAULT_DAYS = 90;
const MAX_DAYS = 400;
const empty = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers });

/** The body as text, or null once it's over the limit, whatever its headers say. */
async function readBody(request: Request): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) return null;
      chunks.push(chunk);
    }
  }
  return new Blob(chunks as Uint8Array<ArrayBuffer>[]).text();
}

function parse(text: string): UsageReport | null {
  try {
    return UsageReport.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

async function report(request: Request, env: Env): Promise<Response> {
  const text = await readBody(request);
  if (text === null) return empty(413);
  const r = parse(text);
  const today = dayOf(Date.now());
  // The app drops a day after a week; the extra one is for clocks.
  if (!r || r.day > today || r.day < addDays(today, -USAGE_DAYS_KEPT - 1)) return empty(400);
  await saveReport(env.DB, r);
  return empty(204);
}

const digest = async (s: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

/** HTTP Basic with any user name. Hashes are compared, so the time taken says nothing. */
async function allowed(request: Request, password: string | undefined): Promise<boolean> {
  const [scheme, value] = (request.headers.get("authorization") ?? "").split(" ");
  if (!password || scheme?.toLowerCase() !== "basic" || !value) return false;
  let given: string;
  try {
    given = atob(value);
  } catch {
    return false;
  }
  const [a, b] = await Promise.all([digest(given.slice(given.indexOf(":") + 1)), digest(password)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ (b[i] ?? 0)), 0) === 0;
}

const refused = (headers: Record<string, string> = {}) =>
  empty(401, {
    ...headers,
    "www-authenticate": 'Basic realm="Mythra Code usage", charset="UTF-8"',
  });

async function dashboard(request: Request, env: Env): Promise<Response> {
  if (!(await allowed(request, env.DASHBOARD_PASSWORD))) return refused();
  return new Response(page(await readStats(env.DB, Date.now(), PAGE_RANGE)), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

/** Only the app's own windows may read an answer from a page. */
function cors(request: Request): Record<string, string> {
  const origin = request.headers.get("origin") ?? "";
  const vary = { vary: "Origin" };
  return APP_ORIGINS.includes(origin) ? { ...vary, "access-control-allow-origin": origin } : vary;
}

async function stats(request: Request, env: Env, asked: string | null): Promise<Response> {
  const headers = { ...cors(request), "cache-control": "no-store" };
  if (request.method === "OPTIONS") {
    return empty(204, {
      ...headers,
      "access-control-allow-methods": "GET",
      "access-control-allow-headers": "authorization",
      "access-control-max-age": "86400",
    });
  }
  if (request.method !== "GET") return empty(405, { ...headers, allow: "GET, OPTIONS" });
  if (!(await allowed(request, env.DASHBOARD_PASSWORD))) return refused(headers);
  const days = asked === null ? DEFAULT_DAYS : /^\d{1,3}$/.test(asked) ? Number(asked) : 0;
  if (days < 1 || days > MAX_DAYS) {
    const error = `days must be a whole number from 1 to ${MAX_DAYS}`;
    return Response.json({ error }, { status: 400, headers });
  }
  return Response.json(await readStats(env.DB, Date.now(), { days }), { headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/v1/report") {
      return request.method === "POST" ? report(request, env) : empty(405, { allow: "POST" });
    }
    if (pathname === "/api/stats") return stats(request, env, searchParams.get("days"));
    if (pathname === "/" && request.method === "GET") return dashboard(request, env);
    return empty(404);
  },
};
