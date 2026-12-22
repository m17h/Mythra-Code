# Skills and Agent Relay

A skill is a set of instructions for one kind of job, such as "how we publish a release". Agents pick one up
when it fits what you asked.

Mythra uses the skills your agents already have: your own, and the ones in your project. To be sure an
agent uses one, name it: "Use the release skill for this."

## See what an agent gets

In a thread, press the eye button, **What this agent sees**. It lists the instructions, skills and tools that
this thread's agent gets, and what Mythra adds itself.

## Turn a skill on or off

- **For everyone on a project:** press ⋯ beside its name, choose **Skills**, and use the switches.
- **Only for you:** in a thread, use the switches in **What this agent sees**. They count for this project, from
  your next message.

A skill that's off stays on your computer. Agents are told not to use it.

## Give agents rules for your project

Rules that always apply belong in the project's instructions, not in a skill. Press ⋯ beside the project's
name and choose **Instructions**. Mythra keeps them in a file called `AGENTS.md` in your project, and can have
Claude Code read the same file, so all your agents follow the same rules.

Press **Edit** to change a file right there, then **Save** or Ctrl+S. If something else changed the file
meanwhile, Mythra doesn't save over it: you choose whose version to keep. When you add a project that has both
`AGENTS.md` and `CLAUDE.md`, a tab for each shows what it says, and Mythra tells you which agent reads which.

## Keep skills the same on all your computers

[Agent Relay](https://mythra.work/#agent-relay) is a separate app that copies your skills and your
own instructions to every computer you use. You don't need it for Mythra. To see what it looks like, open
**Settings › Agent Relay** and press **What is Agent Relay?**

If you use it, **Settings › Agent Relay** shows what it set up and which skills each agent gets. **Sync now**
fetches the latest. Mythra only reads what Agent Relay set up. To change a skill, use Agent Relay itself.
