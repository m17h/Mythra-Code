# 0013 · More than one Claude or Codex account, switched by the user

- **Status:** accepted; [0024](0024-always-on-counts-and-sign-in-again.md) lets the user renew their own sign-in from Mythra (item 3)
- **Date:** 2026-12-21
- **Decided by:** Morgan
- **Changes:** PLAN.md M3.38 added

## Context

Morgan asked for several Claude and Codex accounts per user, with Mythra moving to the next account
automatically when one plan hits its limit. OpenAI's terms forbid circumventing rate limits, and
Anthropic's plans assume ordinary individual use. T3 Code's FAQ says it "intentionally does not include an
automatic multi-account switcher to avoid risking provider TOS bans", and supports a separate work and
personal account instead. Morgan: "If we can't then we go with #1."

## Decisions

1. **Several accounts per provider, never switched automatically.** A user can add more than one Claude
   and Codex account (for example Work and Personal), name them, and pick which one a thread uses. New
   threads use a default account the user chooses.
2. **When a plan's limit stops a turn, Mythra offers the switch; the user makes it.** The thread shows
   "Continue on <other account>" as one click, which carries the conversation over. Mythra never moves a
   thread to another account by itself, and never rotates accounts to stretch limits.
3. **Each account is the provider's own sign-in.** The user's existing sign-in stays the first account,
   untouched. Extra accounts sign in through the provider's own login flow into a folder only Mythra
   uses; Mythra never handles passwords and never signs anyone out.
4. **Usage shows every account:** its plan limits, and its share of the history.
