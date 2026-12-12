# Project knowledge

Open a project on the computer that owns it and choose **… → Project
knowledge** in the top bar, or search for **Project knowledge** in the
command palette.

Use these notes for priorities, decisions, constraints, known issues and
approaches you ruled out. For example, keep the reason you chose a local
database in **Decisions**, and the oldest file format you still support in
**Constraints**. You write the notes yourself. Agents never fill in these
sections automatically.

## Choose what to share

1. Enter up to 4,000 characters across the five sections. Leave **Include**
   off and choose **Save locally** to keep all notes on the device.
2. Turn on **Include** for the sections you want to give to agents. Choose
   **Review** to see the exact addition to the prompt. The preview replaces
   `@`, `<` and `>` with lookalikes to prevent skill mentions or instruction
   delimiters in the notes from taking effect.
3. Choose **Save and include** to use those sections on new turns. **Back**
   returns to editing. Previous choices apply until you save.

To stop including a section, turn off its switch and save. Turning every
switch off gives you **Save and stop sharing**. **Delete all** clears the
saved notes. Removing the project from Mythra Code also removes its notes.

## Scope and privacy

- Notes belong to one saved project on one computer. All its threads and
  isolated worktrees use the same notes. Chats and other projects get none.
  Notes stay out of repository files and exported project profiles.
- Included sections go to the providers used for project turns, including
  managed sub-agents, scheduled prompts, workflow agent steps and work
  started on the host from a paired computer. Edit notes on the host.
  The provider controls what its own native sub-agents inherit.
- Mythra Code adds selected sections as background after instruction files
  and before learned preferences. Edits apply when the next turn prepares
  its context. Steering a running turn keeps its existing context.
- Keep credentials and sensitive material out of notes. The editor catches
  some common credential patterns. Always read the preview before enabling
  inclusion. Agents can repeat what they receive in their replies.
- Changing or deleting notes cannot recall earlier requests. Provider
  histories, saved conversations and optional [instruction records](../instructions.md#instruction-records)
  may still contain copies.
