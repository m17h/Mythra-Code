# The usage counts' server

A Cloudflare Worker with a D1 database, on Morgan's account
([decision 0023](../../docs/decisions/0023-anonymous-usage-counts.md)). It runs at <https://usage.mythra.work>.

- `POST /v1/report` takes one install's counts for one day, in exactly the shape of `UsageReport`
  (`packages/protocol/src/usage-report.ts`), and replaces what that install sent for that day.
- `GET /` is the dashboard. Its password is the Worker secret `DASHBOARD_PASSWORD`, any user name works, and
  Morgan's PC has it in `~/.mythra-dev/usage-dashboard.txt`.

- `GET /api/stats` gives the dashboard's numbers as JSON, for MC Analytics (below).

It keeps no addresses, headers or logs. Leave `observability` off in `wrangler.jsonc`.

## `GET /api/stats`

The same HTTP Basic password as the dashboard. `?days=` is the range, a whole number from 1 to 400; without it, 90.
Pages may read it only from `http://tauri.localhost` and `tauri://localhost` (CORS).

```ts
{
  from: string;                // "2026-09-27", the range's first UTC day
  until: string;               // its last: yesterday, since a day is reported after it ends
  days: number;
  users: {
    day: number;               // on `until`
    week: number;              // in the 7 days up to it
    month: number;             // in the 30 days up to it
    range: number;
    ever: number;
  };
  turns: number;               // over the range, as are the next three
  activeDays: number;          // one user on one day is one
  activeDaysPerUser: number;   // activeDays / users.range, to 2 decimals
  turnsPerActiveDay: number;   // turns / activeDays, to 2 decimals
  daily: { day: string; users: number; turns: number }[];         // every day of the range, oldest first
  weekly: { week: string; users: number }[];                      // whole weeks by their Monday, oldest first
  monthly: { month: string; users: number }[];                    // whole months, "2026-12", oldest first
  frequency: { days: number; users: number }[];                   // users who were there on that many days
  versions: { version: string; channel: "stable" | "beta"; users: number }[];
  systems: { os: "windows" | "macos"; osVersion: number; users: number }[];
  processors: { arch: "x64" | "arm64"; users: number }[];
  models: { provider: "claude" | "codex" | "openrouter" | "cursor"; model: string; turns: number; users: number }[];
}
```

- `weekly` and `monthly` start with the whole week and month that the range starts in. The last ones are still going.
- `versions`, `systems` and `processors` count each user of the range once, by their latest report. They and `models`
  have the most used first.
- A model that isn't known to be public is `"other"`.
- A wrong password is 401 without a body. A wrong `days` is 400 with `{ "error": string }`.

## Commands

Run them in this folder.

| Command | What it does |
| --- | --- |
| `pnpm run migrate --local`, then `pnpm run dev --var DASHBOARD_PASSWORD:demo` | Runs it on this computer with a database of its own |
| `pnpm run migrate --remote` | Applies new files in `migrations/` to the real database |
| `pnpm run deploy` | Puts the current code online |
| `pnpm exec wrangler secret put DASHBOARD_PASSWORD` | Changes the password |

The app sends here only from the beta and the release. An engine run from source sends to a local one when
`MYTHRA_USAGE_URL` is, for example, `http://localhost:8787/v1/report`.

A changed `UsageReport` goes online here before an app that sends it is released.
