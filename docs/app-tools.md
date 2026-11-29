# Project controls for models

Models in a project conversation can use Mythra Code's own project features,
not only the code. They use the same Run button, Checks button, worktree and
Git status that you use, in the same folder, so everything a model starts shows
up in the app where you can watch and stop it.

## What a model can do

| Tool | What it does |
| --- | --- |
| `start_project_run` | Starts the saved Run command in the Terminal, including the **Before each run** setup, exactly like pressing **Run**. Returns the first seconds of output. |
| `stop_project_run` | Stops the Run command if it is running for this thread. It never stops other commands you started in the Terminal. |
| `read_project_run` | Shows the saved Run command, whether it is running, and the latest Terminal output. |
| `start_project_checks` | Runs the saved checks, exactly like **Changes → Run checks**, and waits up to 30 seconds for the result. |
| `read_project_checks` | Shows the latest check result: passed or failed, exit code, when it finished, and its output. |
| `read_thread_worktree` | Shows whether the thread works in an isolated worktree or the shared project folder, its branch and base, and how many files changed, are untracked, or are ahead or behind. |
| `read_project_git_status` | Shows the branch, its upstream, ahead and behind counts, and the list of changed files. |

The model can only use commands you or a model already saved on the Run and
Checks buttons (models save them with `set_project_run_command` and
`set_project_check_command`). None of these tools take a folder or a command:
Mythra Code always uses the thread's own folder. If a thread's isolated
worktree is missing, nothing runs in the shared project folder instead.

## Permissions

- **Ask to act**: before a run or checks start, an approval card appears in the
  conversation showing the exact saved command. Choose **Start** or
  **Don't start**. If you don't answer within four minutes, nothing starts.
  Stopping a run and reading status never ask.
- **Full access**: runs and checks start without asking.
- **Read only**: the model can read status and output, but cannot start or stop
  anything.

## Where they are available

Project controls are offered to the main conversation of a project thread on
this computer. They are not offered to:

- plain chats without a project,
- sub-agents and their threads,
- workflows and scheduled prompts,
- conversations with provider-native sub-agents turned on,
- messages sent from a paired device. A model never starts or stops anything
  for a conversation that was last driven from another device, and the
  approval card can only be answered on this computer.

## Turn them off

Go to **Settings → Appearance** and switch off **Let models run your project
and checks**. It is on by default. When it is off, the tools are not offered to
models at all; your next message in each conversation picks up the change.

## Notes

- Output from runs and checks is shown to the model as untrusted text. Results
  are size-limited and never include environment variables or secrets from the
  app.
- Terminal output and check results exist only for the current app session.
- Codex older than 0.167 may show its own permission prompt for these tools in
  addition to Mythra Code's approval card.

## For contributors

The tools ride on the private `mythra_agents` bridge described in
[Architecture](ARCHITECTURE.md) and [native sub-agents](native-subagents.md):

- `src-tauri/src/agent_app_tools.rs`: the catalog, strict argument checks and a
  field-by-field, size-bounded projection of every result. Read-only
  registrations get only the read tools.
- `src-tauri/src/agents.rs`: registration (`app_tools` on a root project
  session), routing, and the relay with the thread's frozen execution folder.
  Claude and Cursor permission prompts for these exact tools are answered by
  the app because the app asks the user itself.
- `src/lib/appTools/`: the webview handlers, the Ask-mode approval card
  (`openkiwi/app-tools/start`), and the model guidance.
- `src/hooks/useAppToolsHost.ts`: binds the handlers to the Run button's launch
  path, the Changes panel's checks runner and the Terminal.

To add another group (for example pull requests), add its names to
`APP_TOOLS` in both `agent_app_tools.rs` and `src/lib/appTools/tools.ts`, a
short definition, a validation arm, a result allowlist and a handler.
