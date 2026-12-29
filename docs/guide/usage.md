# Usage and limits

See what's left on your plans, what your AI tools used, and stop paid work before it costs too much.

Press **Usage** at the bottom of the sidebar to open the Usage page. Beside it is one figure, such as
**5-hour · 62% left**, **Weekly · 30% left**, **Monthly · 75% left** or OpenRouter's **$4.20 left**.

## The Usage row in the sidebar

Point at the row, or reach it with Tab, to open a card. It lists every plan's limits with what's left and when
they reset, OpenRouter's credits, and what Mythra's work on API keys cost today.

At the top of the card is **Switch automatically**.

- **On** (the usual way): the row shows the plan of the model you're using. In a thread, that's the thread's
  model. With a sub-agent open, it's still the thread you started, whatever the sub-agents run on. On
  **New thread**, it's the model you've chosen there. On other pages, the row keeps what it showed last.
- **Off**: press a line in the card to keep it in the row. It stays there wherever you are, in threads too.
  Press it again, or turn **Switch automatically** back on, to go back.

If you had picked a line before this version, it's kept. While the line you picked isn't reported, for example
when you're signed out, the row shows what it would automatically and keeps your pick.

The row shows a plan's 5-hour limit if it has one, else its weekly limit, then its monthly limit, then its
credits, then what an API key was billed today. When a provider reports none of these, it says **No plan usage**.

![The Usage page: what's left on each plan, then all AI usage on this computer](images/usage.png)

## What's left on your plans

The box at the top shows each plan's limits, such as **5-hour** and **This week**, and when they reset. Use
**Left** and **Used** to choose how they read. With several accounts, Mythra adds them together here. Press
**2 accounts** to see each one.

The numbers come from your providers. OpenRouter's credits are here too, and in the sidebar.

### Cursor

Cursor's plan shows **This month**, and its **Auto** and **API** parts, with the day it resets. In the sidebar it's
**Monthly**. This works only on Windows.

Cursor doesn't give these numbers to other apps, so Mythra opens Cursor's own command-line tool out of sight,
reads its usage screen, and closes it again. Nothing is sent to a model, and it happens at most every five
minutes. If the screen can't be read, no new number appears and the last one stays. Spending past
your plan (on-demand usage) isn't shown.

## What you've used

**All AI usage on this computer** counts everything Claude Code and Codex did here, in Mythra or outside it.
OpenRouter counts when it ran through Codex, as it does in Mythra. Cursor keeps no record of its
requests, so it isn't counted. Choose any dates, and split the numbers by provider, model, project, thread or
account.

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
2. Press **Set limit** beside **Daily** or **Monthly**.
3. Type an amount in dollars and press **Save limit**.

Mythra warns you at 80%. At the limit, work that's already running finishes, and new paid work waits. Then you
can press **Raise limit**, or **Allow once** for one piece of work.

The limit covers all your keys together, but only what Mythra runs. It can't see what you spend with the
same key in other apps.
