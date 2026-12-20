# 0006: Sub-agent approvals go to the parent agent, never to Morgan

- Status: accepted
- Decided by: Morgan, 2026-12-19
- Supersedes: the parts of [subagents.md](../spec/subagents.md) §4.5 and §5.4 and of PLAN.md §2
  ("Tools can't take privileged actions such as Keep, Land or approvals") that put a child's
  approvals, questions and paid-launch confirmations in front of the user.

## What Morgan said

"Users should not be approving sub agent commands. The parent agent should be good enough to handle
those and if the parent agent is on full access, the sub agents should inherit that as well. But never
should the user be forced to deal with approval from sub agents, that's a terrible design and a horrible
experience if someone is running 10+ sub agents at once."

## Decision

1. **A child inherits its parent's access by default.** A parent on full access gets full-access
   children. A delegation may ask for *less* (for example read-only), never more. The ceiling rules in
   subagents.md §5.2 still hold: no child ever exceeds its parent.
2. **A child's approvals and questions go to its parent agent.** They are delivered to the parent (steered
   into its running turn when safe, otherwise they wake it), and the parent answers them through a
   `/mcp` tool. They never appear on the Desk, in notifications, in the tray count or as approval cards
   for the user.
3. **The parent can only approve what it could do itself.** An answer that would let the child act above
   the parent's own ceiling is refused. A parent in "Ask first" mode may approve its child's command
   (Morgan: "the parent agent should be good enough to handle those").
4. **If no parent can answer,** because the parent thread was stopped, archived or its run failed, the
   child's pending request is denied (fail closed) with a message saying why, and the child carries on or
   ends as its provider decides. Nothing waits for the user.
5. **No user confirmation for paid sub-agent launches.** `delegation.paidLaunch` defaults to `notify`
   (launch, and show the cost source inline). Spending limits (M3.15) still refuse paid launches when a
   budget is reached; that is the user's control over cost.
6. **What stays the user's:** the top-level thread's own approvals, Keep, Land, and the spending limits.
   The user can still open any child thread, read it, steer it or stop it.

## Why

Delegation is meant to remove work from Morgan. Ten children each asking for approval turns one request
into ten interruptions, and the parent agent already has the context to judge them. The safety bound is
the parent's own access level, which Morgan chose.

## What it rules out

- Approval cards for sub-agents in the UI, and sub-agent entries on the Desk's "needs you".
- "Approve all from this run" for paid launches (there is nothing to approve).
