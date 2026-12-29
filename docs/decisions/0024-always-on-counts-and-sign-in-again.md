# 0024 · Usage counts for everyone, and signing in again from the app

- **Status:** accepted
- **Date:** 2026-12-29
- **Decided by:** Morgan, 2026-12-29. The details are the coordinator's and the agents', and Morgan may overrule
  any of them.
- **Changes:** [0023](0023-anonymous-usage-counts.md) items 1, 3 and 7 (the switch goes);
  [0013](0013-multiple-accounts.md) item 3 (the user's own sign-in can be renewed from Mythra); PLAN.md, after 2.0

## Why

- Morgan needs the counts to know how the app is doing, and they cost the user nothing.
- 1.x had a button that opened the provider's sign-in in the browser. 2.0 has one only for extra accounts: when the
  user's own Claude Code or Codex sign-in ends, it sends them to a terminal.

## Decisions

1. **Usage counts have no off switch.** Not in Settings, not in setup, and `DO_NOT_TRACK` no longer stops them.
   What is sent stays exactly what 0023 item 2 lists; this decision adds nothing to it.
2. **The app keeps saying what it sends.** Settings › Privacy shows both lists in full, and setup says it in one
   sentence with "What's shared" behind it. No text may still say or suggest that it can be turned off. Nothing is sent
   before a new user has been through that page of the setup, as before.
3. **Someone who had turned it off counts from the update on.** Nothing from before is counted or sent. There is no
   note in the app about it (Morgan, 2026-12-29: there are hardly any users yet); the release notes say it.
4. **Every provider the user signs in to has Sign in and Sign in again in the app,** for the user's own sign-in as
   well as extra accounts: Claude Code, Codex and Cursor. It's in Settings › Providers, in setup, and in a thread whose
   turn stopped because the provider is signed out. "Sign in again" is there while the provider looks ready
   too, since a sign-in can stop working before Mythra can tell.
5. **It's one click, then the browser.** The provider's own login runs and opens its page; Mythra waits and says when
   it's done. The login's terminal text stays out of the way unless it's needed, such as to paste a code.
6. **It is still the provider's own login and the user's click.** Mythra never sees a password, never starts a sign-in
   by itself, never signs anyone out, and never uses an API-key login. Cancelling leaves the old sign-in as it was.
