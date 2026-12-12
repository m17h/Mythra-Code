# Spending limits

Open **Settings → Usage → Spending → Spending limits** on the computer doing the work. Enter one or more amounts in USD and choose **Save limits**. Blank fields have no limit. Limits start off. Saving here applies immediately, even if you later cancel the rest of Settings.

| Limit | What it counts |
| --- | --- |
| Daily | All covered turns on this computer during the current local day |
| Monthly | All covered turns on this computer during the current local calendar month |
| Per thread | One conversation and its Mythra-managed sub-agents, including future turns in the same conversation |
| Managed sub-agents per thread | All of that conversation’s managed children together. Reaching this limit leaves the parent free to continue within its other budgets. |

For example, with a $10 thread budget and a $3 sub-agent budget, two managed children that use $1.50 each exhaust the child allowance. The parent can still use up to the rest of the $10 estimate, subject to daily and monthly limits. A new thread has its own thread budget, including a separate conversation created by a provider handoff.

## What happens at a limit

Mythra shows a notice when the running estimate crosses 80% and another at the limit. At the limit it declines new covered turns in that scope. This includes queued and timed prompts, automatic continuations, managed agent starts and follow-ups, scheduled prompts and agent steps in workflows. A workflow or schedule can report a failed attempt under its normal error policy. Raising a limit does not automatically replay a refused prompt.

Work already running continues. Several turns can start before any usage arrives, and one turn can make multiple model requests. Steering is part of an existing turn. **Actual charges can exceed a limit.** Set a provider-side cap wherever you need a firm maximum.

Inspect daily and monthly limits in Settings and thread limits in **Tools → Usage** on the execution computer. Raise a limit, wait for the calendar period to roll over or switch to an eligible subscription or local model. Daily and monthly estimates use the local date when usage arrives. Thread totals persist when you close or resume a thread. Editing limits keeps the counters collected since tracking started. **Turn off limits → Turn off and clear** erases those counters and leaves usage history intact.

## Coverage and estimates

- Only new Mythra turns using an OpenAI or Anthropic API key or a paid OpenRouter model count while tracking is enabled. The host applies its own limits to work started from a connected computer. There is no account-wide synchronization.
- Subscriptions, Cursor, LM Studio, explicit OpenRouter `:free` variants, helper requests such as automatic titles, and usage imported from other apps are outside these controls. Native sub-agents run inside provider tools. Mythra cannot limit their individual requests. Costs included in a parent's token report count toward that parent's totals.
- Estimates use the live thread ledger's model and tier rates at the time of each recorded increment. When cache details are missing, the meter uses the highest applicable input rate for unclassified input. Missing usage, unknown prices and unclassified token totals can leave gaps. A partial marker means some reported usage could not be priced. Late usage around an account switch may have incomplete attribution.
- Usage charts can differ because they also include other clients and subscriptions, can apply custom or newer rates and can incorporate reported OpenRouter charges. Those receipts cannot identify individual threads. The meter uses token estimates throughout and never adds those charges a second time.
- Counters, thread IDs and billing assignments stay on the execution computer. The meter stores no prompts, credentials or message bodies.
