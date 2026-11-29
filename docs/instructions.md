# Instructions, project files and instruction records

**Settings → Instructions** holds what every agent is told before your message.
This page covers the rules behind it.

## Your instructions

The editor has **Every provider**, **OpenAI** and **Claude** tabs. A dot marks a
tab that has text. Every-provider text goes first; a provider tab adds to it in
that provider's threads. A profile menu switches between saved sets, and
**What the agent receives** previews the combined text.

Your instructions start empty, but a request is never instruction-free. Mythra
Code adds its own guidance for tools, delegation, finishing work and project
commands, and provider policies and runtime tool instructions still apply.
Learned preferences live in **Settings → Memory**.

## Project files

**Read AGENTS.md from projects** and **Read CLAUDE.md from projects** are
separate switches, both off by default. When on:

- Files are read fresh for each future turn, for every provider, from the
  thread's project folder or its isolated worktree.
- A non-empty `AGENTS.override.md` takes precedence over `AGENTS.md`.
- `CLAUDE.md` falls back to `.claude/CLAUDE.md`.
- The combined limit is 32 KB.
- Nested folders, parent folders and file imports are not read.

## Global instruction files

Mythra Code finds your global Codex CLI and Claude Code instruction files and
shows them as presets in the matching provider tab. `CODEX_HOME` and
`CLAUDE_CONFIG_DIR` are honored.

- Preview a file before you use it. It can contain personal details or
  credentials, so **Use for Codex CLI** / **Use for Claude Code** asks you to
  confirm.
- Using a preset replaces only that provider's layer once you save Settings.
  Other layers stay as they are.
- **Save copy** keeps a local snapshot.
- Finding files and **Refresh** never turn a file on or overwrite your active
  instructions or saved copies.
- A preset you already used, and saved copies, are snapshots. Use the preset
  again to pick up changes made to the file.

### Editing the original file

**Edit original file** opens an editor beside the preset that saves straight
back to that file and shows saving, saved and error states.

- These edits are separate from Settings Save and Cancel. Cancel does not undo
  them.
- If the file changes on disk, or its path is unsafe to write, saving stops and
  your draft is kept.
- Avoid editing the same file in another program at the same time. Outside
  writes can't be locked out on every platform.
- Closing the window normally saves pending edits.

## Instruction records

**Settings → Advanced → Privacy → Record last-turn instructions** keeps a local
copy of what the agent was told on its last turn. It is off by default and
saved per device. Open a record in **Tools → Usage → Request details**.

What a record holds:

- The assembled system text and, separately, skill context you invoked, for the
  latest turn the provider confirmed it started.
- Layer sizes, referenced skills and attachment counts.
- Not your ordinary message or attachment content, Mythra Code's own operating
  guidance, or provider built-in instructions.

A record confirms the provider accepted the turn, not that the model followed
every instruction.

Limits and storage:

- Up to 24 threads, and the first 32,000 instruction characters of each. The
  full character count stays visible.
- Records can contain private instructions, Memory and skill text. They stay on
  this device until replaced, evicted, archived or deleted, even if their
  sources change.
- Turning recording off stops new records and keeps existing ones.
- **Delete records** removes every copy and turns recording off. Chats and
  instruction files stay. It is not secure erasure of filesystem backups or
  database journal remnants.
- Recording makes no extra model request and uploads nothing.
