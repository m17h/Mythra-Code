# Instructions, project files and instruction records

Mythra Code reads `CLAUDE.md` or `AGENTS.md` before your message. You can also
choose [project knowledge](features/project-knowledge.md) to send after the
files and before learned preferences. Chats outside a project get no project notes.

## Which files each turn gets

Every turn reads the files fresh from disk, from the thread's project folder or
its isolated worktree. Chats outside a project get only the global file.

| Provider | Global file | Project files |
| --- | --- | --- |
| Claude | `~/.claude/CLAUDE.md` | `CLAUDE.md` (or `.claude/CLAUDE.md`), then `CLAUDE.local.md` |
| OpenAI, OpenRouter, LM Studio | `~/.codex/AGENTS.md` | `AGENTS.md` |
| Cursor | `~/.codex/AGENTS.md` | Cursor reads them itself |

- `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are honored for the global files.
- A non-empty `AGENTS.override.md` takes the place of `AGENTS.md`.
- `@path` imports in CLAUDE.md files are followed: inside your home folder for
  the global file, inside the project for project files.
- Each file can be up to 128 KB, and a turn's files together up to 256 KB. A
  file that can't be read stops the turn with a message saying which one.
- Nested folders and parent folders are not searched.

A request is never instruction-free. Mythra Code adds its own guidance for
tools, delegation, finishing work and project commands, and provider policies
and runtime tool instructions still apply. Learned preferences live in
**Settings → Memory**.

## Editing the files

**Settings → Instructions** edits the global files, with **Claude** and
**Codex** tabs. These are the same files Claude Code and Codex CLI use, so
edits apply in both places. A missing file can be created there. Edit a
project's files from the top bar's **…** menu → **Project instructions**.
**What the agent receives** shows the layers a turn gets.

- Edits save straight to the file and are separate from Settings Save and
  Cancel. Cancel does not undo them.
- If the file changes on disk, or its path is unsafe to write, saving stops and
  your draft is kept.
- Avoid editing the same file in another program at the same time. Outside
  writes can't be locked out on every platform.
- Closing the window normally saves pending edits.

## Instructions from earlier versions

Earlier versions kept app, provider, profile and project prompts inside the
app. They are no longer sent. Settings → Instructions (and, for project
prompts, the project's instructions) shows them so you can add them to
`CLAUDE.md` or `AGENTS.md`, copy them, or delete them.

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
- Records can contain private instructions, included project notes, Memory and skill text. They stay on
  this device until replaced, evicted, archived or deleted, even if their
  sources change.
- Turning recording off stops new records and keeps existing ones.
- **Delete records** removes every copy and turns recording off. Chats and
  instruction files stay. It is not secure erasure of filesystem backups or
  database journal remnants.
- Recording makes no extra model request and uploads nothing.
