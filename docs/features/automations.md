# Automations

Open **Settings → Automations** on the computer that will run the work. The
Library holds workflows and quick actions. Schedules shows recurring prompts
and automatic workflows together. Existing automations keep their settings
and history.

## Library

- **Quick actions** save individual shell commands. Add a name and command,
  then choose **Add action**. Use the pencil to edit the same action later.
  Run it from **Tools → Actions** in the intended project.
- **Agent workflows** combine prompts and commands. Choose **New workflow**
  to build one, or import a recipe for review. Start one with **Run** or type
  `!` in a project's composer. A manual run can use a different project.
  **Workflow run history** includes both manual and automatic runs.

## Schedules

Enabled schedules appear first, ordered by next run time, followed by
startup workflows and disabled schedules. The switch controls future runs.
Use **Stop** separately to interrupt a running workflow. Automatic runs
require Mythra Code to stay open.

- **New prompt** repeats one instruction in Chats or a project. Choose an
  interval or specific daily times, a provider and model, and whether to
  reuse a thread. Daily times follow the computer's local time zone.
- **New workflow** starts with an interval. Choose a default project for
  automatic runs. You can change the trigger to **When Mythra Code starts**.
  Review the saved permissions, commands and model before saving.
- **Edit** changes the same workflow shown in the Library. To remove its
  schedule and keep the recipe, set its trigger to **Manual**. To delete the
  recipe, use the Library.
- **Copy to a disabled workflow** makes a separate recipe from an interval
  prompt in a project. The original prompt keeps its schedule. Disable it
  before enabling the new workflow if you only want one run.

When a project folder changes, open **Edit** and review the new location
before saving. If the schedule was disabled, enable it again when ready.
Changing the destination of a recurring prompt starts a fresh conversation.
A missing isolated checkout also stops automatic delivery. Restore it or
choose a new conversation before continuing.

**Recent automatic runs** shows the latest twelve entries from both kinds
of automation. A prompt marked **started** reached a thread. Open that
thread to see the result. Choose **Details** for a workflow's steps,
retries and recorded output.
