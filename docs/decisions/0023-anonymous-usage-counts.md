# 0023 · Anonymous usage counts

- **Status:** accepted; the switch (items 1, 3 and 7) was removed by [0024](0024-always-on-counts-and-sign-in-again.md)
- **Date:** 2026-12-26
- **Decided by:** Morgan, 2026-12-26: on by default with a clear switch, in 2.0, sent to a server on Morgan's own
  Cloudflare account. The details are the coordinator's and the agents', and Morgan may overrule any of them.
- **Changes:** PLAN.md section 1 (telemetry is no longer excluded; this replaces it) and M7 (I10); product.md;
  screens.md (Settings › Privacy, setup); the README, website and Mythra Work's About page at release

## Why

Morgan wants to know how many people use Mythra Code, how often, and with which models. 1.x promised "no
telemetry or analytics", so 2.0 says plainly what it sends, keeps it to counts, and lets anyone turn it off.

T3 Code's approach is the one to avoid: on by default with no switch in the app, and user IDs built by hashing
the accounts in people's Claude and Codex sign-in files.

## Decisions

1. **A random install ID.** Made once, on the user's computer, from a random source; never derived from an
   account, a machine ID, a user name or a path. Turning sharing off and on again keeps it; there's no reason to
   reset it, but deleting Mythra's data does.
2. **One report a day, counts only.** For each day the app was used, a report with:
   - the install ID, the date (UTC), the app version and channel (stable or beta), the OS (Windows or macOS) and
     its major version, and the CPU architecture;
   - how many turns ran on each provider and model, by their public IDs (for example `claude-opus-5-6: 14`).

   Never prompts, replies, code, file or project names, paths, repository URLs, branch names, account names,
   e-mail addresses, keys, error text or IP-derived location. The server stores no IP address. The report's
   shape is a strict schema, and a test fails if a field is added without changing this decision.
3. **On by default, with a clear switch.** Settings › Privacy, "Share anonymous usage counts", with one line
   saying exactly what is sent. Setup says it once, in a sentence, with the switch right there. Off means nothing
   is sent, including the report for the current day. The standard `DO_NOT_TRACK=1` environment variable turns it
   off as well and the switch says why.

   **"Anonymous" alone is not enough** (Morgan, 2026-12-26). Next to the switch, two lists say what we receive once a
   day and what we never receive: chats, prompts or replies, code or files, project or file names, account names or
   e-mail addresses, keys. Settings shows both in full; setup has one sentence and the same lists behind "What's
   shared". The first list names every field of the report, and a test fails when it and the schema differ. The IP
   address is said as "never stored": a server always sees where a request comes from, and this one doesn't keep it.
4. **Dev builds never send.** Betas send, marked as beta.
5. **Sending is safe to repeat.** A report for an install and a day replaces the previous one for that day, so a
   retry can't count twice. A failed send waits for the next day's attempt; days not sent within 7 days are
   dropped. Nothing ever blocks the app or shows an error to the user.
6. **Morgan's own server.** A Cloudflare Worker with a D1 database on Morgan's account. It accepts reports and
   serves a private dashboard: users per day, per week and per month, how often people use the app, versions,
   OS, and the model mix. The dashboard needs a password kept as a Worker secret and on Morgan's PC outside every
   repository.
7. **Said plainly everywhere.** The README, the website, the user guide and Mythra Work's About page say what
   is sent and how to turn it off, replacing "no telemetry". The 1.x About page stays true for 1.x.
