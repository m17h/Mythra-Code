# 0008: Round 3.1 UI approved; T3-style sub-agents with guidance; Claude and Codex only; phone later; Inbox

- Status: accepted
- Decided by: Morgan, 2026-12-19
- Changes: PLAN.md M0.12 (done), M6 (moved after 2.0), the provider scope, subagents.md §8 (maximum depth),
  and adds M3.24.

## What Morgan said

"Btw the UI we have now is mostly pretty good. We can implement it now and make changes to it as needed."

"Idk what you mean by agents that start with their own agents. We should probably just do sub agents the
way T3 Code does them at this point. The only thing I'd add is in settings lets allow users to write in a
text box how and when certain models should be used as sub agents by other models unless told specifically
otherwise by the user in a chat."

"For now we'll only do Codex and Claude. Well, if we can run the other providers through a harness that
give those models the ability to do things the way Claude and Codex can, then maybe we can but I don't want
a whole harness baked into Mythra Code if we can help it."

"Phone access can also wait. That's way down the road."

"Desk isn't bad but if you think Inbox is better, go for it."

## Decision

1. **The round 3.1 direction is approved** (M0.12 done). The UI is built from it now, with round 3.2's
   additions (logos, visuals, settings, Inbox) folded in, and changed as needed after Morgan uses it.
2. **Sub-agents work the way T3 Code's do: one level.** A top-level thread can start sub-agents; a sub-agent
   does its own work and can't start sub-agents of its own. The maximum depth default goes from 2 to 1.
   The limit is enforced, not only an instruction. Nothing about nested sub-agents needs designing.
3. **Sub-agent guidance (M3.24).** Settings has a text box: "How and when to use other models as
   sub-agents" (for example "Use GPT for code review. Use Haiku for quick searches."). It's added to the
   instructions of every agent that can delegate, on every provider. What the user says in a chat
   overrides it. It's empty by default.
4. **Claude and Codex only.** No other provider in 2.0, and no harness of our own. Another model is
   considered later only if an existing harness already gives it agent abilities (for example Codex's own
   custom-provider config, or a vendor CLI speaking ACP). The Cursor/ACP adapter is no longer promised for
   2.1; it's a maybe.
5. **Phone and other-machine access move after 2.0** (all of M6). The UI doesn't group by machine for
   now.
6. **"Desk" is called "Inbox"** in the UI. Internal names (`DeskEntry`, `desk.*` methods) stay as they are.
