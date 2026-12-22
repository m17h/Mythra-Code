# Usage and limits

See what's left on your plans, what your AI tools used, and stop paid work before it costs too much.

Press **Usage** at the bottom of the sidebar. Beside it is what's left of a plan's 5-hour limit,
or of its weekly limit if no plan has a 5-hour one. In a thread, it's the plan of the provider you're
working with there.

Point at it to see every plan's 5-hour and weekly limits, when they reset, and what Mythra's work on API keys cost
today. Press a line to keep that one in the sidebar. Press it again to go back to the usual one.
In a thread, the line you press shows only while you stay on that thread.

![The Usage page: what's left on each plan, then all AI usage on this computer](images/usage.png)

## What's left on your plans

The box at the top shows each plan's limits, such as **5-hour** and **This week**, and when they reset. Use
**Left** and **Used** to choose how they read. With several accounts, Mythra adds them together here. Press
**2 accounts** to see each one.

The numbers come from your providers. Cursor doesn't report any.

## What you've used

**All AI usage on this computer** counts everything Claude Code and Codex did here, in Mythra or outside it.
OpenRouter counts when it ran through Codex, as it does in Mythra. Cursor keeps no record, so it isn't
counted. Choose any dates, and split the numbers by provider, model, project, thread or account.

- **API key** shows **Spent on API keys**: an estimate of real money.
- **Subscription** shows **Equivalent API cost**: what the same work would have cost with a key. You didn't
  pay this. Your plan covers it.

All costs are estimates. Your provider's bill is what counts.

For Claude Code, the history starts about a month before you first opened Mythra, because Claude Code deletes
its own logs after 30 days. From then on, Mythra keeps the numbers.

## Before extra work starts

A second attempt, a second opinion and plan items you send are extra work. Before any of them starts, you see
what's left on the plan or key that pays for it. You have to tick a box first, such as **Start it anyway**,
when:

- an API key or a cloud account pays for it, or Mythra can't tell what does;
- your plan's limit is used up, or may not have enough left;
- it would go over your [disk budget](inbox.md#free-up-disk-space).

You can also pick another model or account right there. Mythra never does that for you. A second opinion can't
start on a plan that's used up.

## Set a spending limit

A spending limit covers work you pay for with API keys. Your subscriptions aren't affected.

1. Open **Settings › Providers** and press **Spending limits** to open it.
2. Press **Set limit** beside **Daily**, **Monthly** or **Thread** (the most any one thread may cost).
3. Type an amount in dollars and press **Save limit**.

Mythra warns you at 80%. At the limit, work that's already running finishes, and new paid work waits. Then you
can press **Raise limit**, or **Allow once** for one piece of work.

The limit covers all your keys together, but only what Mythra runs. It can't see what you spend with the
same key in other apps.
