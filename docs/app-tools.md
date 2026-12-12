# Project controls for models

Models in a project conversation can use Mythra Code's own project features,
not only the code. They use the same Run button, Checks button, worktree, Git
status and thread pull request panel that you use, in the same folder, so
everything a model starts shows up in the app where you can watch and stop it.

## What a model can do

| Tool | What it does |
| --- | --- |
| `start_project_run` | Starts the saved Run command in the Terminal, including the **Before each run** setup, exactly like pressing **Run**. Returns the first seconds of output. |
| `stop_project_run` | Stops the Run command if it is running for this thread. It never stops other commands you started in the Terminal. |
| `read_project_run` | Shows the saved Run command, whether it is running, and the latest Terminal output. |
| `capture_project_preview` | Requests a [site snapshot](features/project-preview.md) at the local origin printed by the current saved Run process. The model can choose a wide or narrow window. |
| `start_project_checks` | Runs the saved checks, exactly like **Changes → Run checks**, and waits up to 30 seconds for the result. |
| `read_project_checks` | Shows the latest check result: passed or failed, exit code, when it finished, and its output. |
| `read_thread_worktree` | Shows whether the thread works in an isolated worktree or the shared project folder, its branch and base, and how many files changed, are untracked, or are ahead or behind. |
| `read_project_git_status` | Shows the branch, its upstream, ahead and behind counts, and the list of changed files. |
| `read_thread_pull_requests` | Lists every pull request linked to the thread, base of the stack first: state, draft, head and base, a checks summary with the names of failing checks, review decision, mergeable state and URL. Returns the saved snapshots unless asked to refresh, which uses the panel's own refresh. |
| `read_pull_request_checks` | For one linked pull request: every check with its state and details link, read fresh from GitHub, plus the last part of the failure log for up to three failing GitHub Actions jobs. |
| `create_thread_pull_request` | Pushes the thread's current branch and opens a pull request, exactly like **Create a pull request** in the panel, then links it to the thread. Takes a title, description, target branch (or a linked PR to stack on) and draft flag. |
| `link_thread_pull_request` | Links an existing pull request in the thread's repository, like **Link another pull request**. Changes only the thread. |

The model can only use commands you or a model already saved on the Run and
Checks buttons (models save them with `set_project_run_command` and
`set_project_check_command`). None of these tools take a folder, a thread or a
command: Mythra Code always uses the calling thread and its own folder. If a
thread's isolated worktree is missing, nothing runs in the shared project
folder instead.

Pull request tools follow the panel's rules. A new pull request needs a topic
branch; a branch whose pull request is already linked needs a new branch before
another one can be stacked on it. Only committed history is pushed:
uncommitted changes stay in the folder (the panel's **Commit every change in
this folder first** box is never ticked by a model). `read_pull_request_checks` only
reads pull requests linked to the thread. Merging, closing, marking ready for
review and review comments have no tool; they stay with you.

## Permissions

- **Ask to act**: before a run or checks start, an approval card appears in the
  conversation showing the exact saved command. Choose **Start** or
  **Don't start**. If you don't answer within four minutes, nothing starts.
  Stopping a run, linking a pull request and reading never ask.
- **Full access**: runs and checks start without asking.
- **Site previews** always require two desktop decisions, including in Full access. The first permits visiting the displayed address. The second shares only the reviewed image with the provider.
- **Creating a pull request** publishes to GitHub, so it always shows an
  approval card first, in Ask to act and in Full access. The card shows the
  repository, the branch and its target, the title, the draft flag, the commit
  and the start of the description. Choose **Create pull request** or
  **Don't create**. If you don't answer within two and a half minutes, nothing
  is pushed or created. If the branch or its latest commit changes while the
  card is open, nothing is created.
- **Read only**: the model can read status, output and pull requests, but
  cannot start, stop, link or create anything.

## Where they are available

Project controls are offered to the main conversation of a project thread on
this computer. They are not offered to:

- plain chats without a project,
- sub-agents and their threads,
- workflows and scheduled prompts,
- conversations with provider-native sub-agents turned on,
- messages sent from a paired device. A model never starts, stops, links or
  creates anything for a conversation that was last driven from another
  device, and the approval card can only be answered on this computer.

## Turn them off

Go to **Settings → Projects → Model permissions** and switch off **Let models run your project
and checks**. It is on by default. When it is off, the tools are not offered to
models at all; your next message in each conversation picks up the change.

## Notes

- Output from runs and checks, pull request titles, check names and check logs
  are shown to the model as untrusted text. Results are size-limited and never
  include environment variables or secrets from the app.
- Failure logs come from the GitHub CLI's failed-step view of a GitHub Actions
  job named by the pull request's own check link. Checks from other services
  return their name, state and details link only.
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
- `src/lib/appTools/`: the webview handlers, the approval card
  (`openkiwi/app-tools/start`), and the model guidance.
- `src/hooks/useAppToolsHost.ts`: binds the handlers to the Run button's launch
  path, the Changes panel's checks runner, the Terminal and the thread pull
  request panel.
- `src/hooks/useThreadPullRequest.ts` exposes `access`: the panel's refresh,
  link and create addressed by thread (`ThreadPullRequestAccess` in
  `src/lib/threadPullRequests.ts`), so a tool acts on the calling thread even
  when another thread is on screen.
- `github_pr_checks` in `src-tauri/src/github_pr.rs` reads one pull request's
  checks and, for failing GitHub Actions jobs of that repository, a bounded
  tail of `gh run view --job <id> --log-failed`.

To add another group, add its names to `APP_TOOLS` in both
`agent_app_tools.rs` and `src/lib/appTools/tools.ts`, a short definition, a
validation arm, a result allowlist and a handler.
