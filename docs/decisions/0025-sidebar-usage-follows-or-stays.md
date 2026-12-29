# 0025 · The sidebar's usage follows the thread or stays put, with OpenRouter and Cursor in it

- **Status:** accepted
- **Date:** 2026-12-29
- **Decided by:** Morgan, 2026-12-29 (what to change). The details are the coordinator's and the agents', and Morgan
  may overrule any of them.
- **Changes:** [0017](0017-dev-build-findings-round-1.md) F2 and [0019](0019-dev-build-findings-round-2.md) G11 (what
  the Usage row shows); PLAN.md, after 2.0

## Why

- The row already followed the thread, but nothing said so and there was no choice. A pin didn't hold inside a
  thread, and opening a sub-agent on another provider changed the figure.
- OpenRouter's credits were only on the Usage page, and Cursor's usage was nowhere.
- "Its own private folder" and "Run, checks and worktrees need a project" on a new chat say what is obvious.

## Decisions

1. **A new chat says nothing about its folder or what it can't do.** Both lines go, with the row that held them.
2. **The Usage row has two modes, chosen in its card.** *Switch automatically* is a switch at the top of the card.
   With it off, the row shows the line the user picked, everywhere, in threads too.
3. **There is one stored value: the pin.** No pin means automatic. Picking a line pins it and turns the switch off.
   Turning the switch on, or pressing the pinned line again, clears the pin. Turning it off pins what the row shows.
   Whoever had a pin keeps it; everyone else is on automatic. The pick for one thread only (0019, G11) is gone.
4. **Automatic follows the parent thread's model,** on the account it runs on. An open sub-agent, or sub-agents at work
   on other providers, never change it. On New thread it follows the model chosen in the composer. On other pages the
   row keeps the provider it last followed; before there is one, it shows the tightest limit, as before.
5. **What it shows for a provider:** its 5-hour limit, else weekly, else monthly, else its credits, else what its API
   key was billed today, else "No plan usage".
6. **OpenRouter's credits are a line in the card and a figure in the row,** read when the app opens too, not only on
   the Usage page.
7. **Cursor's usage comes from Cursor's own `/usage` screen.** Cursor has no usage API for individuals, no command that
   prints it, and nothing in ACP. Mythra opens the CLI in a hidden terminal, runs `/usage`, reads the percentages and
   the reset date, and closes it. It sends no prompt to a model. If the screen can't be read, no number is shown.
8. **Mythra doesn't read Cursor's saved token to call its private dashboard service.** Other tools do. It would work
   without notice only until Cursor changes it, and Mythra handles no provider's sign-in itself (0024, item 6).
