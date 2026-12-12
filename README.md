# Mythra Code

Run coding agents in parallel, pick up work with another provider, and review the changes before you ship. Mythra Code is a local-first desktop workspace for OpenAI, Claude, Cursor, OpenRouter and LM Studio. Use your own accounts and work across your computers.

**[Download the latest release](https://github.com/m17h/Mythra-Code/releases/latest)** · **[Website](https://mythra.work)** · **[Report an issue](https://github.com/m17h/Mythra-Code/issues)**

Releases support **Apple silicon Macs** and **Windows x64**. Intel Macs and Linux are not supported. Each release includes both platforms.

## Get started

1. Install the macOS DMG or Windows installer from the latest release. On macOS, copy the app into Applications. On Windows, the installer is not Authenticode-signed, so you may see an **Unknown publisher** warning; download only from the official release page.
2. Connect one provider in guided setup or **Settings → Models & accounts**. Install its runtime if asked.
3. Add a project folder, or start a chat without one. GitHub is optional.
4. Pick a model and a permission mode below the composer, then say what you want.

In a new project, **Draft a question about this project** gives you an editable starting point. Reopen setup from **Settings → General → Guided setup**. Check for app updates in **Settings → Updates**.

## Providers and accounts

Set up only the providers you want, in **Settings → Models & accounts**.

| Provider | What you need | How Mythra Code connects |
| --- | --- | --- |
| **OpenAI** | A Codex runtime and either a ChatGPT account with Codex access or an OpenAI API key | Official Codex sign-in through App Server, in its own Codex home. |
| **Claude** | Claude Code CLI and either an eligible subscription login or an Anthropic API key | The local Claude Code headless runtime. |
| **Cursor** | Cursor Agent and an eligible signed-in account | Cursor's ACP interface and your account's model catalog. |
| **OpenRouter** | An OpenRouter API key **and the Codex runtime** | OpenRouter's Responses-compatible endpoint through Codex App Server. |
| **LM Studio** | A running LM Studio server **and the Codex runtime** | A local model through Codex App Server, at `http://127.0.0.1:1234/v1` by default. |

Mythra Code does not bundle Codex; it finds the Codex CLI, or the runtime inside ChatGPT for macOS. Model pickers read each provider's live catalog. Charges stay with the provider and account you choose, and sub-agents and background features bill the account set for them. See [Accounts, billing and credentials](docs/accounts-and-billing.md) for the details.

### Subscription or API key

For OpenAI and Claude, choose **Subscription** or **API key** in Models & accounts. Mythra Code uses only that method. It never switches for you when credentials are missing, limits run out or the provider errors. Billing changes apply at once (Settings **Cancel** does not undo them) and are refused while that provider has work running.

**Settings → Usage → Spending** offers optional [spending limits](docs/features/spending.md). Get a warning at 80% and pause new paid turns at estimated daily, monthly, thread or managed sub-agent limits. Active work continues and some usage is outside the meter. Use your provider’s dashboard for actual charges and hard caps. Claude's API key is passed to its runtime, so only enable tools you trust. [Billing details](docs/accounts-and-billing.md#subscription-or-api-key) covers sign-in switching, saved keys and subscriber credits.

## Everyday work

### Chats and project threads

- **Chats** are conversations without a project folder. Project tools are not available in them.
- **Projects** are folders you choose. Each thread keeps its own messages, drafts, attachments and running state.
- **Shared project** threads all work in the same folder. For parallel work, choose **Isolated worktree** before the first message to give the thread its own folder and branch. This needs a Git repository with at least one commit.

Sidebar search matches thread titles and conversation text for every provider.

- **[Activity](docs/features/activity-inbox.md)** brings requests, active work, interruptions and recent results together across projects and connected computers. Choose a row to open its conversation.
- **[Switch providers](docs/features/provider-handoff.md)** from the composer. Review the handoff draft before sending. For an isolated thread, sending creates a separate managed branch with the source worktree’s Git changes. The original remains available.
- **[Review a run](docs/features/run-summary.md)** by opening the status line above a reply. A saved diff shows the checkpoint interval. File links show the current checkout, which may have changed since then.

Threads keep working while you view another one. While a turn runs, **Send** queues a follow-up you can edit or remove, **Steer** corrects the current turn, and **Stop** ends it.

New queued follow-ups remember the project, provider and checkout. If you deliberately moved the conversation to a different checkout in the same project, review the failed message and retry it there. To change the project or provider, send a new message in the intended conversation.

Agents can ask you structured questions. Claude pauses for the answer; Codex can keep working while a question is open. Your answer steers the running turn or starts a follow-up.

For precise feedback, select text in a reply or in **Changes → Diff** and add a feedback note. Send notes alone or with a prompt.

### Background work and recovery

Open the command palette and choose **Reload interface** to rebuild the desktop while agents and queues keep working. Save open panels first. End any live phone session and handle its draft before reloading.

In **Settings → General**, enable **Status in the menu bar**, then **Keep running when I close the window**. Both options start off. Closing hides the window and keeps your panels open. To unload the interface, choose **Run in background** in the command palette. Agents, schedules and paired connections stay active. Use the status icon to return, respond to requests or quit. Quitting ends local execution.

After a crash, Mythra can [recover recent provider output](docs/features/provider-recovery.md), unanswered requests and eligible queued messages. If delivery was interrupted, check the conversation before retrying. [Automatic workflows](docs/features/automation-engine.md) can continue only at a confirmed step boundary. A full restart clears the process’s in-memory recovery records.

### Instruction files

Use **… → [Project knowledge](docs/features/project-knowledge.md)** for project-specific decisions, constraints, priorities and known issues. Preview the sections you want to include with future prompts. These notes stay local until you enable a section for sharing with agents.

Every turn reads your instruction files fresh from disk. Claude gets your global `CLAUDE.md` and the project's `CLAUDE.md` and `CLAUDE.local.md`. OpenAI, OpenRouter and LM Studio get your global `AGENTS.md` and the project's `AGENTS.md`. Cursor gets the global `AGENTS.md` and reads project files itself.

**Settings → Instructions** edits the global files, the same ones Claude Code and Codex CLI use. Edit a project's files from the top bar's **…** menu → **Project instructions**. Instructions saved in earlier versions of the app are no longer sent; Settings shows them so you can add them to a file. Learned preferences live in **Settings → Memory**, and Mythra Code adds its own tool guidance. See [Instructions](docs/instructions.md) for the details.

**Escape stops the active run** is off by default. Turn it on in **Settings → General**. Escape always closes menus and dialogs.

### Permissions

| Mode | Use it for |
| --- | --- |
| **Read only** | Inspecting and explaining without granting file-write access. |
| **Ask to act** | Coding with the runtime's workspace protections and approval requests for actions that need permission. |
| **Full access** | Trusted work where the agent may edit files and run commands without those approval prompts. |

Each provider's runtime enforces these modes in its own way; they are not one shared sandbox. Read only can't guarantee that third-party tools have no side effects. Review the tools and MCP servers you enable in **Settings → MCP & language servers**, and use Full access only where you mean it. Claude threads use only the MCP servers listed there, not servers added with `claude mcp add`.

### Sub-agents

Turn on **Sub-agents** in the composer, then pick how they're chosen:

- **Automatic:** ask for the ones you want in your message, such as "have two Opus agents review this and a Sol agent write the tests". The main agent spawns exactly what you name, from any provider whose account and runtime are ready. If you don't name any, it can still start sub-agents when splitting the work helps.
- **My crews:** build crews in **Settings → Sub-agents → Crews** (each member is a provider and model you choose), then pick one per thread in the composer with one click. The agent can only use that crew's members. Change members for one thread, then save the change to the crew or as a new crew.

When OpenAI or Claude is set to bill your **API key**, a Mythra Code sub-agent on that provider never starts on its own: the first time the agent tries, Mythra Code asks you in the thread, and allowing it applies to that thread only. This covers sub-agents Mythra Code runs, in either mode. It doesn't cover the provider's native sub-agents, which that provider starts and bills itself.

- The composer's **Sub-agents** button shows the sub-agents working on the current turn and the ones that finished during it. It also keeps the on/off switch and the choice between Mythra Code and the provider's native sub-agents.
- Set how many run at once (up to **24**, counting only children) in **Settings → Sub-agents**.
- In **Automatic** mode, OpenRouter is only used for sub-agents with the models you pick in **Settings → Sub-agents**, and only when you ask for OpenRouter or one of those models. In **My crews**, an OpenRouter member runs the model you put in the crew whenever the agent uses that member. Either way it bills per token to your OpenRouter key.
- You can see each child's work, and children can't start their own sub-agents.
- Children follow the parent's permission mode through their own runtime.

Each sub-agent uses its own provider's plan or credits, so parallel work uses up limits faster.

## Tools panel

Open the right-side Tools panel with **⌘B** on macOS or **Ctrl+B** on Windows. Use **⌘K / Ctrl+K** for the command palette.

The tabs are grouped on the panel's rail: **Changes, Git** | **Files, Terminal, Actions** | **Sub-agents, Usage, Skills & MCP**. Checkpoints live in **Changes** and the worktree lives in **Git**, beside the work they belong to.

| Tab | What it does |
| --- | --- |
| **Changes** | Review what changed. **Files** lists changed files to stage, unstage or discard; **Diff** shows every file's patch to read, comment on (feedback for the agent) and widen; **Checkpoints** lists the snapshot each model run saves, to preview, restore or reapply, plus conversation recovery (fork, undo last turn). Commit from the footer, request an AI review, and run project checks. |
| **Git** | Work with local branches and commits, fetch, pull and push, connect GitHub, and manage a thread's pull request. An isolated thread's **Worktree** section sits under the branch: review its work, copy changes to the shared project, merge locally, recreate it, or clean it up. A shared-folder thread shows one line there instead. |
| **Files** | Search project files, preview text, and attach files and images to the next message. |
| **Terminal** | Run commands in a terminal scoped to the project or isolated worktree. |
| **Actions** | Run the project's Run command and checks, quick actions and workflows. |
| **Sub-agents** | Follow sub-agent status, inspect their work, and interrupt them. |
| **Usage** | Inspect thread usage, cost and context. |
| **Skills & MCP** | Turn skills on or off and connect the MCP servers available to this thread. Set them up in **Settings → Skills** and **Settings → MCP & language servers**. |

**Keyboard.** **⌥⌘1…⌥⌘0** (Ctrl+Alt+1…0 on Windows) open Tools destinations: 1 Changes, 2 Git, 3 Checkpoints (in Changes), 4 Worktree (in Git), 5 Files, 6 Terminal, 7 Actions, 8 Sub-agents, 9 Usage, 0 Skills & MCP.

**Run your project.** Save a Run command once from the top-bar **Run** control, or choose **Find run command** to have a model look at the project and suggest one. Finding a command never launches the app or installs anything. An optional **Before each run** command does setup first; if it fails, nothing launches. Commands run in the thread's working folder, including its worktree.

**[Preview a local site](docs/features/project-preview.md).** Open the menu beside Run, choose **Preview local site**, and capture the page in Chrome, Edge or Chromium. Compare two captures or mark a spot and add the image and a note to your draft. When an agent requests a preview of a running project, you approve opening the site and sharing the resulting image separately, even in **Full access**.

**Run checks.** **Run checks** in **Changes** and **Actions** runs your saved test or validation command. Agents can save it while working on tests, and **Find checks** looks for an existing setup; it doesn't write tests. Failures can go back to the agent as feedback.

**Let models drive Run, Checks and pull requests.** In a project conversation, the model can start and stop the saved Run command, run the saved checks, and read the Run output, the latest check result, the thread's worktree and its Git status. It can also read the thread's linked pull requests and their checks (with failure logs), link an existing pull request, and create one for the thread's branch. It uses the same commands, folder and pull request panel as you do, so you can watch and stop everything. In **Ask to act**, you approve starting a Run or Checks command. **Full access** lets the model start those commands directly. Creating a pull request always requires approval. **Read only** conversations can only read. Merging, closing and reviews stay with you. Turn it off with **Let models run your project and checks** in **Settings → Projects → Model permissions**. See [Project controls for models](docs/app-tools.md).

**Recover source changes.** In Git projects, checkpoints save tracked and untracked files (not ignored files or build output) without touching your branch or staging area. Restoring takes a safety snapshot first. Checkpoints don't replace backups, and rolling back the conversation is a separate action.

## Local Git and GitHub

You can work fully locally: start a Git repository, branch, stage, commit, and merge an isolated branch into the shared project, all without a GitHub account.

Connecting **Settings → GitHub** adds cloning, publishing, and pull requests through the official GitHub CLI. A branch does **not** automatically create a PR. Each thread can link several PRs: existing ones you attach, and ones you create with your own title, description and target branch. Creating another PR from a thread that already has one offers **Stack on #N**, which targets that PR's branch, so a whole stack of stacked PRs can live on one thread. The Git panel lists every linked PR from the base of the stack to the top, each with its own checks, review status and actions. The inbox card shows the primary PR's number, a **+N** count for the rest, and the colour of whichever needs attention most.

- **Push** publishes commits. Uncommitted changes stay local.
- **Automatically publish branches and commits** is a project setting, off by default. It pushes new branches and commits; it never commits files, pulls, or opens PRs.
- **Merge on GitHub** merges the PR on GitHub but does **not** update your local folder. Use **Update local _branch_** (for example, **Update local main**) to bring the result into a clean shared project.
- The merge dialog can **archive the thread after a successful merge**. Archived threads stay recoverable and the local checkout stays.
- **Merge into local project** is a worktree action that merges locally, without a GitHub PR.

PRs and merge methods follow your repository permissions and branch rules. github.com is supported. See the [Git and pull-request guide](docs/thread-pull-requests.md) for details and safeguards.

## Work on another computer

> **Use your other computers.** Turn on *Let my other computers use this one* on the computer you want to use. On the computer in front of you, open the machine picker at the top of the sidebar, choose the other computer, and choose *Request access*. Allow it on the other computer and you are connected, both ways if you left the box ticked. Both need Mythra Code open and the same network.

Use another computer on your network as if you were at it: same sidebar, conversation, composer and Tools panel, with that computer's projects, threads, models and files. Prompts, model calls and file changes run on the selected computer, with its accounts. Switching computers never interrupts work on either one.

It's off by default. Until you turn it on, Mythra Code doesn't listen for connections or look for other computers. There's no cloud relay or account: the computers connect directly and encrypted, only after you allow it. The computer being used can be minimized, but not quit.

### Pair two computers

1. On the computer you want to use, turn on **Let my other computers use this one** in the machine picker or **Settings → Connections → Devices**. On a Mac, choose **Allow** if macOS asks to use the local network.
2. On the computer in front of you, open the machine picker, choose the other computer under **Nearby computers**, and choose **Request access**.
3. On the other computer, answer the request: **Allow full use**, **View only** or **Decline**. The request shows the asking computer's name and a short code.

Each direction is set up separately. The request offers to set up both ways with one Allow. A declined request stays under **Declined requests** for 7 days in case you change your mind.

### What a paired device can do

Each connected computer has its own access, which you change under **Devices → More** on the computer being used. Changes apply at once. **Turn on all** sets every switch, for computers that are yours.

| Switch | What it allows |
| --- | --- |
| **View** | See conversations and project files, including anything a model or tool printed. A transcript can contain private information, so only pair devices you trust. |
| **Work** | Send prompts, stop work, change queued messages, and approve commands or answer questions one at a time. |
| **Full access** | Let tasks it starts run without approval prompts. With this off, its tasks run at **Ask to act** or lower, even in a thread set to Full access. |
| **Terminal** | Run any command on that computer. Run, Checks, and worktree actions need this too. |
| **Git changes** | Commit, push, and manage branches and pull requests. Also needs Terminal, because Git can start other programs. |
| **Restore checkpoints** | Put files back to an earlier saved state. Also needs Terminal. |
| **Manage projects** | Add and remove projects and change their settings, prompts, skills, and tools. Needs **All projects**. |

Every switch below View needs Work. Sign-ins, API keys, always-allow approvals and a device's own access can only be changed at the computer itself.

**Projects are not a sandbox.** Choosing projects limits what a device can open in Mythra Code, not what a running task can do. A model with enough permission can read files and run commands outside those projects. Only give Work to devices you'd trust at the keyboard.

Removing access disconnects the device at once. Work it started keeps running; anything it queued but not yet delivered is refused.

### Network visibility

While hosting is on, or while you look for computers, Mythra Code uses network discovery (Bonjour on macOS, DNS-SD on Windows). **Show this name to nearby computers** controls only the name it announces, and is off by default. Your computer still appears under its `.local` hostname, because discovery needs that. The announcement never includes your device key.

On Windows, a network marked Public can block incoming connections; Devices settings tells you what to try. Guest Wi-Fi often keeps devices apart.

Conversations from another computer aren't saved on the one you view them from, apart from unsent drafts and queued messages. Theme, panel sizes, model favorites and settings stay per computer. See the [design contract](docs/features/remote-lan.md) for the full rules.

### Phone companion

For a short session with one local thread, open **Thread and project actions → Phone companion**. This optional [mobile view](docs/features/mobile.md) uses a loopback port through your own SSH tunnel. Review recent messages and suggest a draft for desktop review. Separate opt-ins let you answer single, non-secret Codex questions and make one-time decisions on eligible Codex commands. Sharing ends when you switch threads or after 20 minutes.

## Skills, workflows, and scheduled work

### Skills: reusable instructions

Choose a folder in **Settings → Skills**, enable a skill, and mention its alias, such as `@review`, in a prompt. Skills can pull in other enabled skills and local `.md`, `.markdown` or `.txt` files. Mythra Code checks these before sending, shows what it added under **Skill context**, and blocks the message rather than send incomplete context. See the [skills guide](docs/skills.md) for syntax, limits and examples.

### Workflows: reusable multi-step recipes

Find quick actions and workflows in **[Settings → Automations → Library](docs/features/automations.md)**. Build a recipe from agent prompts and optional shell commands, for example: review a change, run checks, summarize. Each run opens a project thread with step status and history.

- Run a recipe on any project. Its saved project is the default for manual runs and the target for automatic ones.
- Agent steps can use any provider. A recipe saves its model, permissions and run settings, so review them when you switch providers.
- Add inputs, pass one step's output to the next, and set conditions, retries and failure handling.
- Export and import `.mythra-workflow.json` files. Imports open for review and use your own model and permissions; projects, schedules and run history are not shared, and referenced skills must be installed separately. Check prompts, commands and input defaults for private information before sharing.
- Type **`!`** in the composer to find a recipe, then click it or pick it with the arrow keys and Enter. Enter alone doesn't pick the first result, and `!` followed by a space stays plain text.

Recipes can also run on an interval or when Mythra Code starts. **Settings → Automations → Schedules** brings recurring prompts and automatic workflows together with their [run history and recovery rules](docs/features/automation-engine.md). Automatic work runs only while the app is open, and unattended runs get no extra permissions to skip approvals or questions.

Workflows are Mythra Code recipes. They don't import Claude Code or Cursor hooks, commands or automations, and Claude's personal CLI settings and hooks don't apply to Mythra Code turns.

## Make it yours

**Settings → Appearance** sets themes, chat fonts, app scale, the effort slider and provider logos. **Settings → General** turns on **Automatic thread titles**. **Settings → Projects** sets per-project defaults, and its **Project profiles** list shows what each project changes from the app (provider and model, look, instructions, Run and Check commands, sub-agents). Copy those settings to another project or export a `.mythra-project.json` file. On import you review each part, and Run and Check commands start unticked.

Automatic titles send the start of your first message to the title model you pick, even when the thread uses another provider. A title you write yourself always wins.

**Settings → Instructions** edits your global instruction files; see [Instructions](docs/instructions.md). To keep a local copy of what the agent was told on its last turn, turn on **Settings → Advanced → Record last-turn instructions** (off by default) and open it in **Tools → Usage → Request details**. Records can contain private text and stay on this device until you delete them; see [instruction records](docs/instructions.md#instruction-records).

## Usage and privacy

**Settings → Usage** shows this device's tokens, daily activity, model and provider breakdowns, and estimated API-equivalent cost. Cost estimates are separate from subscription bills. Usage can include local Codex and Claude Code history. OpenRouter can report billed charges and the current credit balance. Quota bars use what providers report; missing data is not zero usage. See the [usage guide](docs/usage-dashboard.md) for coverage and pricing.

Mythra Code has no telemetry, analytics or crash reporting. Conversations, settings and usage stay on your computer, but **local-first does not mean offline**: prompts, context and tool results go to the provider you chose. Titles and command discovery go to the provider picked for them. LM Studio on your own machine keeps inference local.

Other network traffic: provider sign-in, app and runtime update checks, model and pricing catalogs, GitHub, other computers if you turn that on, and any network tools or MCP servers you use. Pricing checks never upload prompts or usage. Provider runtimes have their own storage, network behavior and policies.

API keys go in the operating system's credential store. Model text renders without raw HTML. Agents with command access can still use credential-aware tools on your computer, so permissions matter. See [credentials](docs/accounts-and-billing.md#credentials).

## Build and contribute

The desktop shell is **Tauri 2 / Rust**, with a **React / TypeScript** UI. Codex App Server powers OpenAI, OpenRouter, and LM Studio; Claude Code and Cursor have dedicated runtime adapters. See [Architecture](docs/ARCHITECTURE.md) for the component and state model.

Requirements:

- Apple silicon macOS or Windows x64.
- Node.js **20.19+**, npm, and stable Rust/Cargo.
- Native Tauri prerequisites: Xcode Command Line Tools on macOS; C++ Build Tools and WebView2 on Windows. See [Tauri's setup guide](https://v2.tauri.app/start/prerequisites/).
- The runtime and account for each provider you want to try. GitHub CLI for GitHub features.

```bash
git clone https://github.com/m17h/Mythra-Code.git
cd Mythra-Code
npm ci
npm run desktop
```

`desktop` opens **Mythra Code Local Dev**, with its own app data, separate from the packaged app. `npm run dev` starts only the web frontend, without the native desktop bridge.

When you change user-facing behavior, update this README or the linked guide in the same PR. Describe what the current app does; version-specific changes go in release notes.

Automated tests and checks are disabled locally and on GitHub until Morgan explicitly reintroduces them. There are no lint, type, unit, browser, native GUI, performance or CI gates for contributions, merges or releases. Compilation and release packaging remain available. Follow the [merge procedure](docs/operations/merging.md) for authorized PR handoffs and merges.

Use `npm.cmd` in PowerShell if script execution policy blocks the default wrapper.

| Command | Purpose |
| --- | --- |
| `npm run build` | Compile the production web frontend. |
| `npm run desktop:build` | Build a local macOS `.app` or unbundled Windows executable without updater artifacts. |

A local package shares app data with an installed app, so don't run it while the installed app is doing work.

### Releases

Downloads and version-specific changes are on [GitHub Releases](https://github.com/m17h/Mythra-Code/releases). This README describes the current source, which can be ahead of your installed release.

Publishing needs an explicit release request and version. Maintainers run `npm run release -- <version>` on the Mac. It builds macOS locally and Windows over SSH from the same commit, signs both updater packages, notarizes macOS and publishes one release with both platforms. See [Building and publishing a release](docs/operations/releasing.md).

## More documentation

- [Accounts, billing and credentials](docs/accounts-and-billing.md)
- [Instructions, project files and instruction records](docs/instructions.md)
- [Skills and nested references](docs/skills.md)
- [Local Git and thread pull requests](docs/thread-pull-requests.md)
- [Project controls for models](docs/app-tools.md)
- [Usage, pricing, and historical estimates](docs/usage-dashboard.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Work on another computer: design contract](docs/features/remote-lan.md)
- [Performance](docs/PERFORMANCE.md)
- [Windows contributor notes](Windows/README.md)

## Acknowledgements

Mythra Code takes product-design inspiration from [T3 Code](https://github.com/pingdotgg/t3code)'s inbox-oriented experience. Its implementation uses its own React, Zustand, and Tauri architecture. Thanks to [T3 Tools](https://t3.gg/) and the maintainers of the open-source runtimes and libraries that make this app possible.
