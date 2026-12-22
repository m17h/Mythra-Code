# 0018 · A project's default access level, and what a repository may not ask for

- **Decided by:** the coordinator, 2026-12-22, fixing new threads that ignored the project's access level.
  Morgan can overturn it with a later record. It narrows the merge order in
  [0004](0004-project-agent-config.md).

## Decisions

- **A new thread starts on** the access picked on the screen, else the project's, else the user's default mode
  for the provider, else Ask first.
- **The repository's file can only make access stricter.** `.mythra/project.json` is in the repository, so
  whoever wrote the code wrote it. If it asks for Edit files or Full access, itself or by naming a preset,
  Mythra keeps Ask first and says so in the project's Permissions, with one click to allow it.
- **A looser level counts when the user chose it in Mythra.** That choice is in the personal layer, in the
  engine's database. Choosing a level for "Everyone on the project" writes both: the file for the team, and the
  user's own copy. Each teammate accepts it on their own computer.
- **An accepted level doesn't grow.** Someone who allowed Edit files stays there if the file later asks for
  Full access.
- **The limits on sub-agents and follow-ups follow the same rule** (added 2026-12-22, when personal limits
  turned out to be saved but never applied). The user's own limit applies; the file alone can lower one but
  not raise it above the user's preset or Mythra's default. Raising one for "Everyone on the project" keeps a
  copy for the user, and what a file asks for beyond that is shown with one click to allow it. When a
  follow-up wakes its agent is a preference, not a limit, so the file may set it.
- **Threads and sub-agents that agents start are unchanged:** the launcher's level, or a lower one it asks for,
  never the project's default.

## Rules out

- Taking a loose level from the file because the project is trusted. Trust is about the project's own commands.
