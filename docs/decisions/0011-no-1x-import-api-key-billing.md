# 0011 · No 1.x import; Claude and Codex can bill to the user's own API key

- **Status:** accepted
- **Date:** 2026-12-21
- **Decided by:** Morgan, after testing the import on the installed Alpha 1 build
- **Changes:** PLAN.md sections 1, 4 and 7; M7.1 dropped; M3.32 and M3.33 added; supersedes the import
  part of [0010](0010-parity-review-providers-chats-cleanup.md) (its decision on automatic import)

## Context

M7.1 brought 1.x's projects, chats and threads into 2.0 automatically. On the installed build it worked,
but Codex threads (61 of 126 here) came over with only their titles, because 1.x left their messages in
Codex's own files, and the old data's cleanup was still unbuilt. Morgan also asked for 1.x's API-key
billing back.

## Decisions

1. **2.0 doesn't import 1.x data.** Morgan: "let's just forget importing from 1.x honestly. We really
   don't need it."
   - The importer (`packages/import-v1`, core `import/`, the Mythra 1.x settings panel, the `oldData`
     protocol surface) is removed. 2.0 starts empty; 1.x's data stays where it is, untouched.
   - The schema migrations stay forward-only: a migration that already shipped to the beta stays in the
     list (a no-op is fine), so no installed database is left ahead of the code.
   - Bulk cleanup's "removed items never come back" guard for imports (`removedBefore`) goes with it.
   - The release notes say plainly that 2.0 starts fresh and 1.x keeps its own data.
   - The update drill no longer checks an import.
2. **Claude and Codex can be billed to the user's own API key.** Morgan: "I would love for users to also be
   able to use their API keys from Anthropic and OpenAI too if they want. And they'd be able to swap to it
   from settings just like before."
   - **Per provider, a choice in Settings › Providers:** the provider's own sign-in (subscription), or an
     API key saved by Mythra. The key lives only in the OS keychain and is never shown, logged or sent in
     events. Switching applies to new sessions; a running turn keeps the billing it started with.
   - **Claude:** the saved key reaches the CLI as `ANTHROPIC_API_KEY` only when the user chose API-key
     billing (CLAUDE-001's explicit opt-in). The billing source is still checked before content is sent,
     and never falls back from one billing to the other.
   - **Codex:** the key never goes through `codex login` and never touches the user's `auth.json` or
     `config.toml` (shared mode stays read-only, as for OpenRouter). It reaches Codex through the
     thread's own model-provider override and an environment variable, the way OpenRouter does.
   - **API-key billing turns on costs and spending limits** for that provider, as for OpenRouter.

3. **Follow-ups after the first build (2026-12-21, M3.34).** Morgan: "If a user is working with Claude via
   API key and are on full access, it should not ask for approvals. And fix the openrouter thing too
   obviously. And where we show usage for the current active provider, openrouter should display
   remaining credits too."
   - A permission mode means the same on a key as on a sign-in: Full access never asks.
   - OpenRouter reports a rejected key like the others.
   - The usage display shows OpenRouter's remaining credits when OpenRouter is the active provider.

## Consequences

- The scope stays the same size: the import's code and its open follow-ups (Codex history, the old-data
  cleanup panel) leave, and API-key billing comes in.
- 1.x users who update start with an empty 2.0. Their 1.x data remains on disk.
