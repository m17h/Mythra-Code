# 0004 · Where project agent settings live, and how AGENTS.md and CLAUDE.md stay in sync

- **Decided by:** the M3.17/M3.18 backend agent, 2026-12-19. The specs don't say where per-project
  agent settings are stored or how the two instruction files are kept consistent; PLAN.md section 1
  ("Added by Morgan") asks for both. Morgan can overturn either choice with a later record.

## Decisions

- **Shareable settings live in the project: `.mythra/project.json`.** Role defaults, permission level,
  disabled skills, sub-agent limits, follow-up policy and the chosen preset are things a team wants to
  share and review like any other source file, and Git already owns the source (PLAN.md section 2,
  "What lives elsewhere"). The file is versioned (`"version": 1`), migrated in memory on read, never
  written by a Mythra older than the file, and updated by read-modify-write on the raw JSON so keys
  a newer Mythra added survive.
- **Personal overrides live in the engine's database,** not in a second file. The database is the one
  durable store for user state (PLAN.md section 2), and a personal file inside the repo would be one
  `git add .` away from being shared. The engine passes the override to `resolveAgentConfig`.
- **Merge order:** built-in defaults → preset → project file → personal override, field by field, with
  the origin of every effective value reported. Access and the limits on sub-agents and follow-ups
  are the exception: the project file alone never loosens them ([0018](0018-project-default-access.md)). The personal layer may also pick a different preset.
  Sub-agent roles inherit unset fields from `main`, except that a role on another provider never takes
  `main`'s model or effort.
- **Permission is stored as Mythra's `AccessLevel`,** not a provider-native mode id, so one setting works
  for both providers; the engine maps it through `Capabilities.permissionModes`.
- **Skills are all enabled unless listed in `skills.disabled`.** That matches native discovery (D1).
  Native discovery means a disabled skill in a folder the provider scans can't be hidden from it; the
  engine leaves it out of injected indexes and tells the agent not to use it.
- **AGENTS.md is the one copy of shared instructions, and CLAUDE.md imports it with `@AGENTS.md`.**
  Codex reads only AGENTS.md (CODEX-049); Claude Code reads only CLAUDE.md but expands imports
  (CLAUDE-069). So both see the same text with nothing to copy. A mirrored copy drifts the first time
  someone edits one file by hand; a symlink needs Developer Mode on Windows and turns into a plain text
  file when Git's `core.symlinks` is off. Claude-only text can stay below the import. Two files that
  differ are reported as `diverged` and are linked only after the user picks `useAgents`, `useClaude`
  or `keepBoth`, against the revisions they saw.

## Rules out

- A personal config file in the repo, and a global "presets" file outside the engine's database (user
  presets are stored by the engine and passed in).
- Mirroring or symlinking AGENTS.md and CLAUDE.md.
