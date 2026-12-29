# Product spec (M0.3)

Source of truth: [`docs/rebuild/PLAN.md`](../rebuild/PLAN.md). Where this spec and the plan disagree, the plan
wins; fix this file. Wire shapes live in [`protocol.md`](protocol.md), state machines in
[`lifecycle.md`](lifecycle.md), sub-agent tools in [`subagents.md`](subagents.md).

This spec says **what the user sees and does, and which states exist**. It says nothing about layout,
colour or component choice; that comes from the design direction in `docs/design/`. "Shows" below means
"the information is available on that surface", not a visual decision.

Tags: **[A1]** in Alpha 1 · **[M4]** evidence layer, after Alpha 1 · **[M5]** plans · **[M6]** other machine
and phone.

---

## 1. Glossary

| Product term | Meaning | Wire name |
| --- | --- | --- |
| Project | A folder on one host. Git or not. | `Project` |
| Task | A request plus pinned done criteria, anchored to a base snapshot. Owns ≥1 attempt. | `Task` |
| Attempt | One line of work on a task: one provider conversation, one checkout. Shown to the user as a **thread**. | `Thread` |
| Run | One send to an agent, from submit to terminal state. | `Turn` (to avoid clashing with the Run button) |
| Receipt | Evidence record produced when a run ends. | `Receipt` |
| Check | An approved command Mythra runs itself. | `CheckDefinition` / `CheckRun` |
| Done criterion | A pinned sentence, command or manual check. | `Criterion` |
| Desk | Home: the queue of what needs the user, across hosts. | `DeskEntry` |
| Run button / Run session | One of the project's saved Run commands, executing in a checkout. | `RunSession` |
| Child | A managed sub-agent: a linked task + thread started by a parent run. | `ChildTask` |
| Host | One machine's engine. Every entity lives on exactly one host. | `hostId` |
| Chat | A thread with no project of the user's, in a private folder of its own (§2.21). | `Thread` in the `builtin: "chats"` `Project` |
| Plan | A Markdown file of the project with checkbox items, shown as a board (§2.23). | `PlanBoard`, `PlanItem` |

An ordinary chat **is** a task with one attempt and no criteria. The user never has to think about tasks
until they pin a criterion or try another approach.

---

## 2. Concepts

### 2.1 Project [A1]

**Sees:** name, path, host, Git or not, trust state, default provider/model, Run config, approved checks,
managed worktrees with disk use. Sidebar groups threads by project (and by host in M6).

**Does:** add a folder; rename; trust/untrust; set the worktree setup command ("Before each worktree");
set Run commands; approve checks; show its folder in File Explorer or Finder; remove it with its
threads, from its ⋯ menu or in bulk cleanup (§2.22).

| State | Meaning | Allowed |
| --- | --- | --- |
| `untrusted` | Added, not trusted. | Conversation and agent turns. **No** setup commands, checks or Run. Fetches and pushes leave the project's own Git hooks, programs and credential helpers out. |
| `trusted` | User confirmed they trust code in this folder. | Everything. |
| `missing` | Path no longer exists. | Read history; relink path; remove. |
| `removed` | Out of Mythra, with its threads; the folder stays. | Add the folder again, as a new project. |

Rules:
- Non-Git folders get conversation only: no worktrees, snapshots, diffs, checks against trees, Keep or
  rollback. The UI says so once per project.
- Trust is per project per host and never copied from 1.x.
- A fetch or push that fails without what was left out, or a push to a folder on this computer, says so and
  offers "Trust this project" (GIT-053). Trusted, Git has the project's settings and the user's credentials.

### 2.2 Task [A1 implicit, M4 explicit]

**Sees:** title (the first message's first line at once, then a short generated title, §2.19; editable),
the original request, pinned criteria, all attempts with
their latest Receipt, and the task's overall state.

**Does:** rename; pin/edit/remove criteria [M4]; try another approach [M4]; archive.

| State | Derived from |
| --- | --- |
| `open` | ≥1 attempt not kept, discarded or archived. |
| `kept` | An attempt was kept (siblings stay as they are). |
| `abandoned` | Every attempt discarded. |
| `archived` | User archived it. |

The **base** is the snapshot the first attempt started from: commit + tree hash, shown as a short hash and
branch name. Every sibling attempt starts from the same base.

Attempts share the task's title, so each one after the first shows its letter wherever a thread is listed:
B, C, or B2 once B was handed off. A letter is never used twice in a task, not even after its attempt is gone.

### 2.3 Done criteria [M4]

**Sees:** a short list on the task, each with its status per attempt and the evidence behind it: under the
message it was pinned from, in About this thread, and on the Receipt. Its history shows every verdict and
the text it judged.

**Does:** pin from any message (user or agent text selection, a command shown in the Work log, or typed);
edit (creates a new version); remove; sign off a manual or statement criterion; override a failed command
criterion with a reason; take a sign-off or an override back. Only in a Git project: a verdict is bound to
the files it judged, so a chat has no done criteria.

| Kind | Example | Satisfied only by |
| --- | --- | --- |
| `statement` | "One provider call after reload" | User sign-off, bound to a tree |
| `command` | `pnpm test -- dedupe` | A passing CheckRun on the current tree (creates/links a check) |
| `manual` | "Open settings, toggle dark mode, no flash" | User sign-off, bound to a tree |

Per-attempt evaluation status:

| Status | Meaning | Displays as pass? |
| --- | --- | --- |
| `unverified` | No evidence yet. | No |
| `passed` | Check passed on this exact tree. | Yes |
| `failed` | Check failed on this exact tree. | No |
| `signedOff` | User signed off on this exact tree. | Yes (marked "signed off") |
| `overridden` | User overrode a failure, with a reason. | **Never.** Shows as override. |
| `stale` | Evidence exists for an older tree or criterion version. | No; history kept |
| `claimed` | Only the agent's `mythra_report` says so. | **Never.** Shown under "Agent says". |

Rules: criteria are versioned; every attempt inherits the current version; agent claims never change a
status, and an agent can't pin, sign off or override; there is no form before the first prompt.

A pinned command uses the project's check with that command when there is one. Otherwise Mythra makes a check
for this task only, which needs a trusted project: it runs after the task's own turns and never in another
thread. Pinning runs nothing by itself; a result the check already has counts at once. A command can also be
proven by one of the task's reproduction checks (§2.6): its run on the attempt decides, and a pass that needs
a look first doesn't count.

A sign-off covers the files the user looked at. If they changed in between, Mythra says so and records
nothing. An override accepts a failure, so it's offered only while the failure is current.

### 2.4 Attempt (thread) [A1]

**Sees:** provider, model, effort, permission mode, auth/billing source, checkout (path, branch, base),
timeline, Work log, queue, open requests, children, Run session, terminal, latest Receipt. Label `A`, `B`
… within a task; a handoff continuation is `A2`.

**Does:** send, steer, queue, stop; change model/effort/permission for the next send; hand off; keep;
discard; archive; open in editor/terminal.

Lifecycle states (persisted):

| `state` | Meaning |
| --- | --- |
| `open` | Accepts sends. |
| `handedOff` | Continued as another attempt in the same checkout; read-only. |
| `archived` | Hidden; read-only until unarchived. |

A thread bulk cleanup removed (§2.22) is `archived` with `removedAt`: gone from every list, never
unarchived.

Review states:

| `review` | Set by |
| --- | --- |
| `unreviewed` | A new Receipt was produced. |
| `reviewed` | User marked reviewed (opening a Receipt **never** does this). |
| `kept` | Keep. |
| `discarded` | Discard. |

Activity (derived, what the sidebar and Desk show): `idle`, `queued`, `starting`, `running`, `stopping`,
`waitingOnYou` (open request), `held` (queue or dispatch hold needs a decision), `unresolved` (delivery
unknown), `checking` (post-run checks running), `waitingChildren` (run ended, children still active).

Checkout kinds: **managed worktree** (default for every attempt in a Git project, branch
`mythra/<task-slug>-<label>`, pinned to the displayed base commit), **project folder** (shared; one writer
at a time), **conversation only** (a chat).

**Every project is a Git repository** (H3). Adding a folder that's in none makes one there, on `main`, with a
first commit of its files, and says what stayed out: likely secrets, files over 50 MB and repositories inside
(GIT-044). A `.gitignore` is written only when there's none. A drive, the home folder and what holds
everything in it are never made one, and a folder inside a repository means that whole repository, which Add project says. A
project from before this is changed only when the user says so, on the new-thread screen or in its settings;
until then, and while Git can't be set up, it's a plain folder whose threads work in it directly.

**A project's repository on GitHub.** Add project can clone one, picked from the account's or by its address. A project
that isn't on GitHub can be published from its settings: private unless the user says otherwise, with its current
branch. There too, its branch is compared with GitHub's and can be pushed. All of it uses the one sign-in in
Settings › GitHub; without it, Git's own credentials.

**Where a thread starts.** From a local branch: the project folder's current one, or the one picked on the
new-thread screen. That branch is the task's for good, and its work lands there (§2.10), whatever is checked
out later. The branch's remote is asked for up to 5 s (GIT-045): when it only has more commits, the worktree
starts from those. When both have commits of their own, or there's no answer, it starts from the local branch and the thread
says so in one line. The user's branch, index and files never move. Uncommitted changes aren't in a
worktree, so the new-thread screen says so before sending, with **Commit them first** and **Start anyway**.

While a repository has no commits there is nothing to make a
worktree from, so a new thread works in the project folder, the new-thread screen says so (decisions/0017), and what
needs a worktree is refused with the reason.

### 2.5 Run (turn) [A1]

**Sees:** a condensed one-line summary per run (status, duration, files touched, commands run), expandable
into the Work log (commands with output, edits, reads, searches, tool calls, sub-agent activity). Streaming
text and reasoning. Each run's status as the engine reports it; never inferred from timers.

**Does:**
- **Send** (idle thread → starts now; busy thread → joins the queue).
- **Steer** (adds input to the running run; only when the provider's capability says so).
- **Queue**: see, edit, reorder, remove queued sends; release a held entry.
- **Stop**: works at any moment, including during startup (latched).
- **Answer** approvals and questions (each can be answered once; a second answer is told who won).
- **Resolve** a run whose delivery is unknown: Retry (new run), "It arrived" (mark delivered), or Discard. And
  one a restart caught before it was sent: send it now, or don't. The thread and the Inbox both ask, and once
  it's answered the thread takes everything again (stop, archive, keep, land, hand off).

| Status | User sees | Next |
| --- | --- | --- |
| `queued` | Waiting (for checkout, provider, or gate — reason shown) | starting, cancelled |
| `starting` | Starting | running, completed, failed, unresolved, cancelled |
| `running` | Working | stopping, completed, failed, interrupted |
| `stopping` | Stopping | interrupted, completed |
| `completed` | Done | — |
| `failed` | Failed, with a kind: usage limit, auth, billing refused, crash, protocol, timeout | — |
| `interrupted` | Stopped (by user, or the engine lost the process) | — |
| `cancelled` | Never sent | — |
| `unresolved` | Mythra can't tell whether the agent got the message. Dependent queue frozen; the choices are shown. | abandoned, interrupted, completed, cancelled (engine proved it never arrived) |
| `abandoned` | User discarded or retried an unresolved run | — |

Delivery (shown on any run that isn't plainly done): **never sent**, **accepted**, **delivery unknown**.
Nothing is ever resent without the user choosing Retry.

Queue entries are bound to the context they were queued in (provider account, model, effort, permission
mode, checkout, Isolated switch) and to the previous run completing. If anything differs at dispatch, the
entry is **held** with the difference shown; the user releases it (adopting the current context), edits it
or removes it.

Requests:

| Kind | Example | Answers |
| --- | --- | --- |
| `approval` | Run `rm -rf build`; write outside checkout; network | Provider-native options, called the same wherever they're shown: **Allow once**, **Allow for this thread** (for the provider's session), **Deny**, or Codex's **Deny and stop**; with optional feedback |
| `question` | Agent asks the user to choose | Options and/or free text |
| `childLaunch` | Parent wants a paid child (API-key or unknown billing) | Approve / reject (shows cost source, scope, checkout) |
| `runControl` | Agent wants to start/stop Run, or change its commands | Approve / reject (starting and stopping: once, or for this thread; a change: each time) |

Unknown provider request types are denied automatically and shown as "denied: unsupported request".

**Visuals and images in the run (decisions/0007).** An agent can show its work visually, inside the
conversation:

- **Charts, diagrams and pages.** It calls `mythra_show` with a title and HTML, SVG, Mermaid or a small
  chart spec, or writes a fenced `html`, `svg` or `mermaid` block in its reply. Each shows as a titled item
  with an inline preview, a full-size view and "view source".
- **Pictures.** Images it generates, screenshots it takes and images it reads or views (from provider tool
  results, or a file in the checkout) show inline, open full size and can be saved.
- **Safe by construction.** Agent HTML runs in a sandboxed frame with no access to the app, the engine, its
  token or the user's files, and no network. An image path outside the thread's checkout is refused.
  Size limits keep one run from flooding the store; when an image is skipped, the run says so once.
- Visuals are stored with the run, so they survive reloads and restarts and show on every client.

### 2.6 Receipt [A1 basic, M4 full]

Produced whenever a run ends (`completed`, `interrupted`, `failed`) in a Git checkout; one current Receipt
per attempt, older ones kept as history.

| Section | A1 | M4 |
| --- | --- | --- |
| Outcome line (status, duration, provider/model, cost estimate) | ✓ | |
| Files changed + diff stats (cumulative vs base; per-run interval on demand) | ✓ | |
| Checks: name, result, exit code, duration, tree hash, link to output | ✓ | |
| Risk flags | ✓ | |
| Agent's report (`mythra_report`), **visibly separate** under "Agent says" | ✓ | |
| Without a report: the agent's last message, quoted there as its own words | | ✓ |
| What the user told it after its first message ("Got 2 extra instructions from you"), with the words | | ✓ |
| Tree hash the receipt is bound to | ✓ | |
| Freshness (`current` / `stale` with reason) | | ✓ |
| Criteria with per-attempt status | | ✓ |
| Base vs attempt for reproduction checks ("Base failed · A passed · B passed, test removed") | | ✓ |
| Side-by-side attempts, findings pinned to diff lines, inline comments (below) | | ✓ |
| Second opinion: what another provider's agent would fix, only when asked for (below) | | ✓ |

Risk flags (each links to the files that triggered it): `testsDeleted`, `testsModified`, `testsSkipped`
(skip/only/ignore markers added), `dependencyChanged`, `lockfileChanged`, `ciChanged`,
`secretFileTouched`, `checkInputChanged` (a file a check's definition depends on, e.g. `package.json`
scripts), `reproScriptEdited` (a script a reproduction check runs, M4.4), `largeDiff` (>1,000 changed lines or
>50 files), `binaryChanged`, `outsideCheckoutWrite` (reported by the provider).

Actions from a Receipt: **Keep**, **Request changes** [M4], **Try another approach** [M4], **Ask for a second
opinion** [M4], **Hand off**, **Discard**, **Mark reviewed**.

Checks are labelled as **observations made on this host**. The Receipt says plainly that a full-access agent
could have influenced them.

**Reproduction** [M4.4] is a section of its own: a command that fails while the problem is there, with its run
on the starting files beside its run on this attempt's, and what the two show together. It counts as fixed
only when the starting files fail and the attempt passes. Passing on both says the check doesn't show the
problem. When the attempt changed a test or how tests run, or wrote a script for the check that nobody approved,
a pass is no longer one: the Receipt names the files and says to look first. Nor is one from before the files
changed (§2.7). The check's approved script is the exception, also when it's a test itself: its approved version
is what ran, so an edit to it takes nothing from a pass. The Receipt still names the script, and says that the
pass counts (decisions/0016). **Add a check** makes one: a command and a name, on the starting files' scripts. If
the attempt wrote or fixed the script, one press approves its version instead.

**Side by side** [M4.5]. With two or more attempts at a task, the Receipt opens on one table: a column per
attempt, and a row for each done criterion, each reproduction check (with its run on the starting files), every
other check, the risks, the findings and the changes. A column's head says where the attempt stands, how long
it ran and what it cost: money on an API key, the plan's name on a subscription. It also says how many extra
instructions the attempt got: they all start from the same request, so one that was told more had more to go by.
Pressing it chooses that attempt: its changes, evidence and actions are below, so the one you pick is one press
from Keep, and then Land. **Compare with** puts another attempt's diffs beside its own, file by file. A cell follows the rules of
the section it's from, so an edited test or an old result is marked here too, and Mythra never names a winner.

**Findings** [M4.5] are notes pinned to lines of an attempt's diff: a **blocker**, something you **should fix**,
or a **note**. You write one by pressing a line number in the changes, or dragging over several; a second opinion
(M4.7) writes them too. A finding follows its lines while the attempt goes on. Once they're gone it's
**outdated**: it says so, shows what they said, and stays listed. Only you resolve one, and you can reopen it.
No finding blocks Keep or Land.

**Second opinion** [M4.7] is an agent from another provider reading an attempt's changes and listing what it
would fix.

- **Only when you ask.** Nothing starts one by itself, after a failure or a restart either. One runs per attempt
  at a time, and you can cancel it.
- **You see who pays first.** You pick the reviewer (any provider but the one that did the work) and its
  account. The dialog says whether your plan or an API key pays, and shows what's left on the plan. At the
  plan's limit it doesn't start.
- **It can only read.** It gets its own copy of the files as the Receipt has them, your first message, what
  counts as done, what the checks found and the diff. It doesn't get what the author says about its own work,
  and settings or instructions for agents that the change edits (`AGENTS.md`, `.codex`) are as they were before.
  Whatever it asks to do beyond reading is refused, and the Receipt says how often that was.
- **What it finds** joins the attempt's findings, marked as a second opinion. Each is on its lines when the
  changes have them; else it says itself which place it means. You resolve them like your own, and Request
  changes sends them. If its answer can't be read as findings, you see it as it wrote it.
- **It's an opinion, not a check.** It doesn't change what counts as done, and it never holds back Keep or Land.
  Once the files change it stays, marked as being about earlier changes.

**Request changes** [M4.5] sends an attempt's open findings, and the Done-when commands that fail on its files, to
its agent as one message. You see the whole message first and can change it; one press sends exactly that, once,
and the attempt goes on in its own thread. While its agent works, the message waits in the queue. Nothing is sent
by itself, and the findings stay open until you resolve them.

### 2.7 Checks and staleness [A1 checks, M4 staleness]

**Sees:** per project, the approved check list (name, command, cwd, kind, timeout, state). Per attempt,
check results bound to tree hashes.

**Does:** accept suggested checks (from `package.json`, `Cargo.toml`, `pyproject.toml`, `Makefile`,
`justfile`…), edit, remove, re-approve, run manually, cancel.

Definition states: `approved`, `needsReapproval` (its command or an input file it depends on changed),
`disabled`. Only `approved` checks run.

Check kinds: `candidate` (runs in the attempt's own worktree after the agent stops, with snapshots
before/after to detect mutation) and `reproduction` [M4.4] (made on a Receipt, for one task; runs on the base
and on each of its attempts, every time in a disposable tree prepared like a new worktree; scripts pinned by
digest, so the approved versions run whatever an attempt did to them; an attempt that edits one gets a flag, and
one that changes any other test gets a flag and its pass needs a look first).

Check run results: `passed`, `failed`, `errored` (could not start, missing toolchain), `timedOut`,
`cancelled` (e.g. superseded by a new run). Plus `mutated` when the tree changed during the check.

Staleness [M4]: a result is **current** only while the attempt's tree hash, the check definition version
and (for criteria) the criterion version all still match. Edit a file and the affected verdict turns stale
within a second. History is kept. Reverting the tree to the exact checked hash makes it current again
(content-addressed). Overrides and sign-offs go stale the same way. A stale verdict keeps its own words
("Passed 10:12") and says why it no longer counts; it's quieter, never a warning colour.

### 2.8 Desk [A1 basic, M4 full]

Home screen, called **Inbox** in the app: the threads that want the user, from every project (and host, M6). A
thread comes in when it needs an answer or has finished, and goes when it's dealt with, seen or working again
[M7.8, I5]. A section shows only when it has something in it.

| Section | Holds | Order |
| --- | --- | --- |
| Needs you (bucket 1) | `question`, `approval`, `childLaunch`, `runControl`, `deliveryUnknown`, `queueHeld`, `checkoutQuarantined`, `spendingLimit`, `providerSignedOut`, `childResultsHeld` | oldest first |
| Finished | `finished`: threads whose work ended and that nobody has looked at since | newest first |
| Working (bucket 4) | `running`: every thread at work, also one that's queued, runs its checks or waits for its sub-agents | oldest first |

Working is folded until opened, because nothing in it waits on the user. The client remembers whether it's open.

**When a thread is in it:**

- **Needs you** holds a request until it's answered or withdrawn. Looking at the thread doesn't answer it, so it
  stays, but it no longer counts as new.
- **Finished** means a run is over with its checks, failed, broke off, or failed a check, or checks started by hand
  ended. Not what the user stopped, not a sub-agent's end (its parent agent's news), and not while its own
  sub-agents work: until they're done the thread is working.
- **A finished thread leaves** once it's been seen, wherever that was: its conversation or its Receipt on screen, from
  the sidebar, a notification or the Inbox. **Mark as seen** does the same without opening it. It also leaves when
  it works again, when the user keeps, discards or marks its work reviewed, and when it's archived.
- **Seen** is kept by the engine (`thread.seen`, protocol.md), so it survives a restart and every window agrees. The
  thread has to be on screen with the window in front and nothing over it. Opening the Inbox sees nothing.
- Work that ended before the app kept this isn't brought up.
- What's reviewed but not landed, ready to review and seen, or has nothing going on isn't listed here. The sidebar
  shows those with their glyphs, and the Receipt has Keep and Land.

**The number beside Inbox** counts what waits and hasn't been seen: requests, and finished threads. The thread in front
of the user doesn't count. It follows the engine live, there's none at zero, and the tray says the same.

**The app opens here when there's news** [M4.9]: something in the first two sections that wasn't there while its
window was last open, so a thread finished, failed its checks or began to wait on the user. Otherwise it opens
where it was, a thread or the Inbox.

- "Open" covers a window that comes back from the tray (§2.20), and a minimized one still counts as open.
- It holds what the engine says waits now against what waited then. No times are compared, so what was answered
  from somewhere else meanwhile isn't news. The client keeps that list, as it keeps where it was.
- Nobody is taken from what they were writing: a page with text that only it has stays, for example a message on
  New thread. Back goes to where the app was.
- Chats and projects without Git have no Receipt. Their finished entry opens the conversation.

**Notifications** [A1, M2.12] come from the desktop app itself, so also while its window is closed (§2.20). A
setting turns them off.

- **What is told:** a request, or anything else that waits on the user; the end of a run; the end of checks
  started by hand; and a run that began by itself after finished work (a queued message, a wake).
- **A run is told once, when nothing of it goes on any more:** after its last check, at the first check that fails,
  or when it breaks off. While its sub-agents work it isn't over, because their results wake it. What the user
  stopped is no news to them, and a sub-agent's end is its parent agent's news.
- **Each of these is told at most once:** not again after a reload, a reconnect or a new window. A message
  that's held a second time is told again.
- **With the window in front,** only requests and failed checks are told, and nothing about the thread on screen. A
  Receipt doesn't show its thread's requests, so those are told there too.
- **A click opens the window on what it's about:** the Receipt of work that has one, else the thread. That comes
  before the Inbox's news.

**Does:** everything from the keyboard, without a mouse (docs/design/system/keyboard.md › Inbox): move, open the
thread or its Receipt, answer a request in place, send or drop a message a restart held back, deliver or dismiss
held results, mark as seen, archive with Undo. The same actions are on the row and its ⋯ menu, and in Ctrl+K.
Answering or acting advances to the next entry that waits, which takes no answer for half a second: a second quick
press isn't for it. Opening never accepts anything.

**Disk space [M4.6].** Worktrees Mythra made, the snapshots it keeps in each project's Git data and the
throwaway copies that reproduction checks and second opinions work in take disk space. One line on the Inbox
says how much; the **Disk space** dialog behind it (also in Ctrl+K and beside every warning) shows the parts,
what's free on that drive, the budget and what can go.

- The engine measures in the background and keeps the last sizes. Nobody waits for it, and the dialog says when
  it last looked. A file a worktree shares with the package manager's store isn't counted, because removing the
  worktree wouldn't free it.
- **The budget is off until the user sets one.** What a new worktree will take is a guess: the usual size of that
  project's worktrees, else of any project's. Going over it asks first for another attempt and for plan items
  (§2.11, §2.23), is a note for a new thread, and refuses a sub-agent's new worktree with the reason. It
  never deletes anything.
- **Cleanup** lists every worktree Mythra made. "Done with" (landed, handed off, discarded, archived) is picked
  already, "Not finished" only when the user picks it, and "These stay" says why. It removes by Land's rules
  (§2.10): never one with uncommitted changes, commits that are on no branch or somebody else's worktree inside
  it, never one something works in, never a branch with commits no other branch has, and nothing without
  Mythra's own marker. It ends by saying what went and what stayed.

### 2.9 Keep [A1]

Records the choice and makes a **reviewed commit on the attempt branch** with the exact tree the receipt
was bound to. Edits made after the receipt stay as uncommitted changes. Siblings are untouched. No merge,
push or deletion.

States: `available` → `committing` → `kept` | `failed` (reason shown: e.g. hooks failed, HEAD moved in a
shared folder). Keeping a stale receipt [M4] requires an explicit "keep anyway"; the attempt records
`keptStale`. Keep never makes an empty commit: an attempt that changed no files has nothing to keep (the
Receipt says so and offers Mark reviewed instead), and changes the agent already committed are kept at
that commit.

### 2.10 Land [M4.8, not in A1]

One **Land** button on a kept attempt's Receipt (decisions/0010), with two choices: **Merge into my
branch** (the one the task started from, §2.4, whatever is checked out now) and **Push and open a pull request**
(into that branch's upstream on GitHub, with Mythra's sign-in to GitHub). Before anything starts it shows the route, what the attempt
changes, the checks that run first and any files that would conflict. A choice that can't run is shown
unavailable with the reason (not signed in to GitHub, no GitHub remote, nothing to merge), and the
other still works. When signing in is what's missing, the button for it is right there.

- **Checks run first**, on exactly what would land: the attempt, merged with the branch's newer commits
  when it has some. A failure stops Land with nothing landed.
- **A conflict stops it with nothing changed**: both branches, their folders and the index stay as they
  were. The Receipt names the files both sides change and offers to hand the conflict to the agent.
- **Your own uncommitted changes are asked about first**, before any check runs. When you changed a file in
  the project folder that the merge updates too, Land lists it (edited, deleted, new or ignored by Git) and
  offers two ways on. **Set them aside** (the default) puts those files in a named Git stash only while the
  branch moves, and back right after, whether it landed or not. **Commit my changes** commits those files, and
  nothing else, on your branch with a message you can edit; the checks then run with it included. Files Git
  ignores are never committed. Changes in other files stay as they are, and Land says so.
- **Files in the attempt's own folder that Keep left uncommitted** (yours from before the task, or changed after the
  Receipt) stop Land before it starts. It names them and the folder, and says to stash them there yourself; **Look
  again** then checks. Mythra never commits, stashes or moves them.
- **Your changes are never lost.** When they no longer fit after the merge, they stay in the stash, and the
  Receipt names it and offers **Put them back**: files changed on both sides then get both versions, marked,
  and the stash stays. After a crash they go back when Mythra starts again.
- **Push to GitHub** is offered after a merge into your branch, while that branch has commits its remote doesn't.
  Land shows how the two compare. Mythra never pushes it unless you press the button.
- **Merge pull request** merges the open one on GitHub from the Receipt. It asks first, with the ways the
  repository allows and GitHub's default chosen. When GitHub doesn't allow it yet, it says why.
- **Once the pull request merges**, there or on GitHub's page, the local branch fast-forwards to it (never a reset) when you come
  back to the thread or choose Check pull request. Nothing polls. An open pull request stays on the Receipt when you
  land again, also when that Land stops. If the browser can't be opened for it, the Receipt says why and gives the link to copy.
- **Then cleanup.** The worktree and its branch are removed only when nothing in it is uncommitted or
  saved only there, the branch is really merged (squash and rebase merges count) and nothing works in the
  folder. The **retention inventory** lists what was removed (and the space freed) and what was kept, and why.

States: `checking` → `landing` → `landed` | `prOpen` (→ `landed` or `prClosed`) | `conflict` (nothing
changed) | `checksFailed` | `failed` (reason shown) | `interrupted` (the engine stopped; nothing is
retried). One click never pushes or opens a pull request twice. An attempt that was sent from a plan can
tick its item once it landed (§2.23).

### 2.11 Try another approach [M4.3]

Starts a sibling attempt **at the original base**, with the same request and the current criteria, on any
provider/model, in a new worktree — even after the first attempt finished, or while it still works. The
sibling does not see the first attempt's transcript.

- **The original base** is what the first attempt started from, files that weren't committed then included. It is
  never the branch's current tip, nor anything an attempt changed. If those files aren't kept any more, or there's
  no Git, it says so and starts nothing.
- **The same request** is the task's first message, with its images and skills. Messages sent after it stay with
  their attempt.
- It's on the Receipt, in the thread's menu and in About this thread. The dialog picks the model, effort,
  access and account, and suggests another provider than the current attempt's when one is ready.
- **What it runs on is shown first, and agreed to when it may cost something [M4.6].** The dialog shows what's
  left on the sign-in it would use: the plan's windows, or the key's credits and spending limit. Nothing starts
  until the user ticks "Start it anyway" when:
  - it's billed to an API key or a cloud account, or Mythra can't tell what pays for it;
  - a window of the plan is used up, or has no more left than the run may take. No provider says what that is,
    so it's a rule of thumb: 20% of a window of hours, 10% of a daily one, 5% of a weekly one, 3% of a monthly
    one, and more for many runs at once (5%, 3%, 1% and 0.5% each);
  - it would go over the disk budget (§2.8).

  Figures the engine got more than 15 minutes ago are dated, and a window whose reset has passed counts as
  unused. A tick is for what was on screen: another model or account, more runs, or a new reason asks
  again. Mythra never picks another account by itself (decisions/0013). Sending plan items asks the same way
  (§2.23), and so does a second opinion (§2.6), which also says who pays and what's left and doesn't
  start at a plan's limit. A reproduction check only runs commands, never a model, so it has nothing to ask.
- When a task has more than one attempt, each one's Receipt lists them all with where they stand, and About
  this thread links to the others.

### 2.12 Hand off [A1]

Continue an attempt on another provider (or model) with a **deterministic, editable briefing** built from
the database, never a model summary: the request, criteria, files changed vs base, checks and their
results, the last agent report, open questions, user-selected excerpts, and the source snapshot identity.

**Does:** open Hand off from a Receipt or thread; pick target provider/model/permission; edit the briefing;
pick checkout: **same checkout** (default; source becomes `handedOff`) or **new worktree from the
snapshot** (source stays open); send.

| State | Meaning |
| --- | --- |
| `drafting` | Briefing generated, editable. |
| `refused` | Source changed since the briefing (tree hash or a new run): "Source changed — regenerate". |
| `started` | New attempt `A2` created with the briefing as its first run. |

With **same checkout**, messages still queued on the source go into the briefing whole. The source's notice says how many are
there, and gives the full text of any that isn't (too long, or edited out).

**Another provider's model, picked under the message box.** No agent can read another provider's
conversation. So in a thread that has one, picking a model of another provider changes nothing yet; Mythra
asks:

- **Hand off…** (recommended): the flow above, on the model that was picked. A sub-agent's thread can't be
  handed off, so it doesn't offer this.
- **Start fresh on *provider***: this thread goes on with an agent that sees the files, but nothing that was
  said before.
- **Cancel**: the thread stays on the model it has.

Another model or account of the same provider asks nothing and keeps the conversation (M3.38), and so does a
thread where nothing has been said yet. Nothing is sent either way: until the next message goes out, a line
under the box says it starts fresh, and going back to the first provider goes on with the conversation.

**An agent that starts without the conversation so far is always said to in the thread**, where it started:
after a change of provider, and when a provider can't reopen its own session.

### 2.13 Managed sub-agents [A1]

A running agent can start **children** on any provider/model via Mythra's tools (details:
[`subagents.md`](subagents.md)).

**Sees:** in the parent thread, a live roster (title, provider/model, isolation, access, billing badge,
status); children nested under the parent in the sidebar and Desk; each child's own thread, openable and
steerable like any other, with a "Delegated by *parent*" banner. Child results reach the parent as tool
results (when it waits) or as a **wake**: a compact "2 children finished" message that steers the running
parent or starts its next run. A wake is an ordinary send (queue binding, spending limits, delivery states).
A child inherits the parent's access by default, and its approvals and questions go to the parent agent,
which answers them within its own access; they never reach the user's Desk or notifications
(decisions/0006). The child's thread shows each request and who answered it.

**Does:** open a child, steer or message it,
stop it (stops its subtree), and after an engine restart **Deliver** or **Dismiss** held child results. In Settings, write
**How and when to use other models as sub-agents** (for example "Use GPT for code review. Use Haiku for
quick searches."): every agent that can delegate gets it in its instructions from its next run, and what
the user says in the chat overrides it (M3.24, decisions/0008). Sub-agents are one level, like T3 Code: a
child can't start children of its own. A
project that opts into `paidLaunch: confirm` also has Morgan approve or reject each paid launch ("Approve all
from this run" too).

| Child status | Meaning |
| --- | --- |
| `awaitingLaunchApproval` | Paid (API-key or unknown billing) launch under the opt-in `confirm` policy (the default, `notify`, launches at once with a notice). Shows provider/model, billing label, price hint, budget headroom, isolation, checkout, access, depth, task preview. |
| `queued` → `starting` → `running` | Normal run states of the child. |
| `blocked` | Child waits on its parent agent's answer to an approval or question. |
| `waitingChildren` | Child's own run ended; its own children are still active. |
| `completed` / `failed` / `interrupted` / `cancelled` | Terminal; a follow-up creates a new task on the same child thread. |
| `launchDenied` | Rejected or refused (ambiguous billing, spending limit, limits). |

Rules: Stop on the parent cascades to the whole subtree; children inherit the parent's permission ceiling
(never more access); subscription launches start immediately with a non-blocking notice; isolation is
`shared` (parent's checkout, inside the parent's writer lease group) or `worktree` (own managed worktree from
the parent's current snapshot); archiving a parent with active descendants is refused (offers "Stop children
and archive"); after an engine restart no wake starts a run by itself. Full rules: `subagents.md`.

### 2.14 Run button [A1]

Trying the app takes no terminal: the user presses Run, and an agent can put the right commands behind it.

**Sees:** per project, up to 20 saved **Run commands**, each with a name and optionally a **Before each run**
command, a folder and a page to open; the first is the default. A Run panel per checkout with live output
(clickable links), status and exit code. When an agent changed the commands, a line in its thread says so, with
**Edit**.

**Does:** Run (the default) / Stop / Restart; pick another command, which takes the running one's place;
**Open** the page it serves (the command's own address, else the first local one it printed); add, edit, remove
and reorder the default. With nothing saved, Run opens **Set up Run**: commands the project's files point to
(package.json, Cargo, Python and others), each added with one press, or **Ask the agent to set it up**, which
sends a message in the thread. Neither starts a model by itself. In the project's settings, **Find run command**
has a model inspect the project read-only and suggest one with a reason; finding never launches or installs
anything.

**A failed run** says so above its output, with the line that tells why, **Ask the agent to fix it** (a message
with the command, folder, result and the end of the output), Run again and Edit commands. A run someone stopped
isn't a failure. The first Run in an untrusted project asks for trust there: **Trust and run**.

| Run session state | Meaning |
| --- | --- |
| `awaitingApproval` | Unused: an agent's start waits as a `runControl` request, before there is a session. |
| `preparing` | "Before each run" executing. |
| `running` | Run command executing. |
| `stopping` | Stop sent; escalates to killing the process tree. |
| `exited` | Ended with an exit code. |
| `failed` | Setup failed, or the command could not start. |
| `lost` | The engine stopped while it ran. |

Runs in the thread's checkout (worktrees included); at most one active Run session per checkout; survives
the window closing; requires a trusted project. Agents can save the commands and start, stop and read Run
through tools, needing approval (`runControl`) for all but reading unless the thread has full access
(lifecycle.md I-S4). The commands stay in Mythra, never in the repository.

Find run command states: `idle` → `finding` (shows provider/model and cost source) → `suggested` | `failed`.

### 2.15 Optional terminal [A1]

Off until the user opens it. An xterm panel running the user's shell in the thread's checkout. Several per
thread allowed. URLs (`http://localhost:5173`) open in the browser; file paths (`src/a.ts:12:4`) open in the
user's editor. The same link detection applies to Run output and Work log command output.

States: `opening` → `open` → `exited` (shell exited, code shown) | `closed`. Survives window close; does not
survive engine exit.

Agents keep their own shells (Claude Code, Codex run commands themselves); those commands and outputs show
in the Work log, not in this panel.

### 2.16 Voice [A1]

Dictation into the composer using the user's own OpenAI or OpenRouter key (stored in the OS keychain; the
only secret Mythra stores; set only from the host UI).

**Does:** push-to-talk (hold) or toggle; the transcript is inserted at the cursor; **never auto-sends**.

States: `unavailable` (no key: shows setup) → `idle` → `recording` (always visibly indicated, elapsed time)
→ `transcribing` → `idle` (text inserted) | `error` (message; audio discarded). Max 5 minutes per
recording. Audio is not stored.

### 2.17 Usage and spending limits [A1]

**Usage panel sees** (order since M3.36): first one compact row with each subscription plan's
provider-reported limits (window usage and reset time), the prepaid credits left on a key that reports them
(OpenRouter: the account's balance or the key's own limit, whichever is lower, read when a window
or the panel opens and after each of its runs; a read that fails shows "unavailable", never an
old number, M3.34), and the spending limit closest to its end. Then, as the panel's main part, the usage history (M3.35, decisions/0012): every
request the AI tools on this computer logged plus Mythra's runs, over any range, by provider, model, project
and Mythra thread, with input, output, reasoning and cache tokens and the **estimated cost** from a maintained
pricing table (dated; an unpriced model is counted but never shown as $0). A billing filter splits it: **All**,
**Subscription** (plan use; its cost is labelled an equivalent at API prices, never spend) or **API key**
(money billed by the token: Mythra's runs on a key, and providers that bill only a key). Subscription and API
key add up to All.

**The sidebar's Usage row** ([0025](../decisions/0025-sidebar-usage-follows-or-stays.md)) shows one of these figures: the
provider's of the thread the user is in (never a sub-agent's), or the one they picked, everywhere. Its card has the
switch between the two, *Switch automatically* ([screens.md](../design/system/screens.md#usage-in-the-sidebar)).

**Spending limits** (in Settings › Providers, under the providers, since M3.36): off by default, only for
API-key billing, and shown only while a provider is billed to a key (or a limit is still set, so it can be
turned off). Budgets: daily, monthly, per-thread, counting every provider's API-key billing together.

| Budget state | Effect |
| --- | --- |
| `off` | Nothing. |
| `ok` | Nothing. |
| `warning` (≥80%) | One notice per budget per period on the Desk and as a notification. |
| `reached` (≥100%) | New paid runs and paid child launches are **paused**: queued with hold `spendingLimit`. Running runs finish. |

**Does:** set/clear budgets; raise a limit; **Allow once** for a single held run (recorded).

### 2.18 What this agent sees (Agent Relay) [A1]

Per thread (or per project + provider before the first send), lists exactly what the provider will load:

- instruction files (global, project, local), each with path, origin (`native` = provider loads it,
  `injected` = Mythra supplies it), size and digest;
- skills: name, description, path, origin (Relay library, user folder, project, built-in), invocation mode
  (`auto`/`manual`), and whether this provider sees it natively, via injection, or not at all;
- duplicates and conflicts (a skill visible twice is an error state, not a warning to ignore);
- Relay status, each part separately: **configured**, **helper present**, **skills deployed (count)**,
  **last known sync**;
- the provider's **Isolated** switch.

**Does:** toggle Isolated per provider; **Sync now** (runs the Relay helper only on click, shows its
report); dismiss the one-time Relay hint when Relay is absent. Mythra never writes to the Relay library or
skill folders.

---

### 2.19 Generated thread titles [A1, M3.22]

After the first message, a thread shows that message's first line at once. Once the first turn reaches
its provider, the engine asks a small model for a 3–7 word title and puts it in place of the first line.
The title names the request as a complete phrase ("Fix the flaky login test"), not what the agent will
do. A longer answer is cut at a word boundary, never mid-word and never ending on "and", "to" or "the".

- **Settings:** on by default. The user can turn it off, or choose the provider and model that writes
  titles. Until they choose, it's **Automatic** (decisions/0017, 9): the newest GPT Luna when Codex is
  ready, else the newest Claude Haiku when Claude Code is, else no titles. "Newest" is by version, from
  the models the provider reports; only the two family names are built in. It's worked out for each title
  and never stored, so it follows what's ready. Settings says which model it is right now ("Automatic ·
  GPT-6 Luna"), or "Automatic · Off" and why, and when it bills an API key.
- **The user's choice stays.** A chosen model that can't be used writes no titles; nothing takes its
  place. **Automatic (recommended)**, first in the picker, goes back. Titles turned off stay off.
- **The call** goes through the user's own setup like any other call: read-only, no tools, an empty
  working folder, a hard time limit (30 s). It never blocks or delays the turn. Its usage is counted like
  any other call's. It's skipped while a spending limit pauses paid turns.
- **Failure** of any kind keeps the first-message title and is only logged; the call is never retried.
- **A rename wins:** a title the user set is never overwritten, even by a call that was already running.
- Child threads, and threads an agent or the engine named, keep their names.

### 2.20 Closing the window [A1, M3.23]

A setting, **When I close the window**: **Quit Mythra Code** (default) or **Keep running in the tray**.

- **Quit** closes the app and asks the engine to stop. If agents (or checks, or Run commands) are still
  working, one dialog says how many and asks what to do with them. Nothing stops unless the user says so.
  - **Leave them running** closes only the window, as if the setting were "Keep running in the tray" this once.
    The tray icon, or starting the app again, opens it.
  - **Stop them and quit**: stopped runs show as interrupted the next time, as after any stop.
  - **Cancel** changes nothing. Escape does the same.
- **Keep running in the tray** hides the window; the tray keeps counts and notifications going, and the
  engine keeps serving other devices (phone access needs this).
- Tray **Quit** asks as before (lifecycle.md §10.2).

### 2.21 Chats [A1, M3.27]

Normal chats, without a project (decisions/0010): "most people would expect that."

**Sees:** a **Chats** section in the sidebar below the projects, with **+ New chat**; **New
thread** offers **Chat**, then the projects (decisions/0017; the welcome screen also offers **Start a chat**); in a
chat, a calm **Chat** note where Run and the terminal would be.

**Does:** everything a thread does that needs no project: stream, approvals and questions, Stop, steer,
queue, sub-agents (they work in the chat's folder), visuals, rename, archive, hand off.

Rules:
- A chat gets its own empty working folder that Mythra owns, beside the state folder
  (`~/.mythra/code-chats/<id>`), never inside it (CODEX-056) and never in a project. It is not a Git
  checkout: no worktrees, snapshots, Run, checks, terminal, Receipt, Keep or Land.
- Project tools are hidden or disabled with one reason ("Chats have no project…"), read from the
  thread's project (`builtin`), never guessed. The engine refuses them too, and so does `/mcp`.
- The engine keeps one chats project per host for them (protocol.md §5.3a); the user never sees it as a
  project and can't adopt its folder as one.
- Inbox, the Desk and usage include chats like any thread. Bulk cleanup (M3.30) selects them like threads.

### 2.22 Bulk cleanup [A1, M3.30]

Clean up the sidebar in one go (decisions/0010): "select all threads and projects they want to remove and
then removing all the selected ones with a single click", with Select all "in case someone wants to start
from scratch at any time".

**Sees:** **Edit** at the end of the sidebar's Projects label. In edit mode every project, thread and chat
row is a checkbox; the nav becomes **Select all** and **Cancel** (Esc), and the foot shows what's selected
("1 project, 4 threads and 1 chat selected") over one **Remove N** button. A project's checkbox selects it
with all its threads (mixed when only some are), and the Chats label selects every chat. Remove N asks
first: what goes; what stays for now and why ("Working", "Needs you"); and the changes nobody kept that
removing would delete, with **Keep these threads** to leave them out. It always says the project folders
and files stay. After removing, a toast says what went; anything that stayed anyway is listed with why.

**One project:** **Remove from Mythra…** in its ⋯ menu asks first, and says what stays (the folder and its
files) and what goes. While something runs in it, it names those threads and can't remove anything.

Rules:
- Removing takes items out of Mythra only. The user's folders and files are never deleted. A removed
  thread's managed worktree and a chat's own folder go with it, unless a thread that stays uses them.
- Work still going on (a turn or a sub-agent working or waiting on you, checks, Run, a terminal, setup)
  keeps its thread, and that thread's project, in Mythra. Removal stops nothing; stop it, then remove it.
- Changes in a worktree or chat folder that nobody kept are listed first and go only when the user
  confirms; unmerged commits keep their branch.
- A project goes with all its threads (archived ones too), and only when every one of them could go.
  Sub-agents go with the thread that started them. The Chats section itself always stays.
- Removal is a soft delete that lasts: removed items stay removed after a restart (protocol.md §5.3b).
  Nothing in the UI brings them back.

### 2.23 Plans [M5]

A plan is a Markdown file of the project with checkbox items, like this repo's `PLAN.md`. Mythra shows it
as a board and sends its items to agents. The file stays the user's: Mythra reads it, and writes one
thing to it, an item's tick, once that item's work landed.

**Sees:** a **Plan** page per project (the project's ⋯ menu, or Plan in Ctrl+K). Its head has the plan's
title, its file (a menu when the project has several plans) and how many items are done. Under it are
three columns:

| Column | Holds |
| --- | --- |
| **To do** | Open items no agent has, under their headings, with their tags and what that part of the plan delivers. |
| **With agents** | Items whose work landed and that aren't ticked yet, then those an agent has, each with what its thread is doing. |
| **Done** | Ticked items, folded per heading in a long plan, with the thread that did it when it was sent from here. |

A thread that was sent from a plan names its item in About this thread and, once it landed, on its Receipt.

**Does:** pick up to ten items and send them, with a model, access and account and an optional note for
every agent; open an item's thread; tick an item whose work landed, or leave it open; open the file in the
editor.

Rules:
- **An item** is a list entry that starts with `[ ]` or `[x]`. Its ID (`M5.1`), `[P]` and tags in brackets
  (`(PC)`, `(Mac)`) count only at its start. Whatever is indented under it, notes and sub-items, belongs
  to it. Code blocks, comments and quotes are skipped.
- **Each item sent is a task with its own thread in its own new worktree**, all from one
  commit: the newest of the project folder's branch, here or on its remote (§2.4). The agent gets the item as the plan has it, where it stands there and the note, and is
  told to do only that item and to leave its checkbox alone. What the item says becomes the task's done
  criteria (§2.3): its open sub-items if it has any, else the parts of its sentence.
- **`[P]` is advice, not a lock.** Sending several items that aren't all marked `[P]` says they may depend
  on each other, and sends them.
- **What they may cost is agreed to first** (§2.11): ten items are ten runs on one sign-in and ten
  worktrees, so the send bar shows what's left for them and asks when that may not be enough.
- **No item is worked on twice.** An item an agent has can't be sent again, nor one that is part of it or
  holds it, nor one whose work landed and is still to be ticked. Neither can a ticked item, or one that
  says something else than when it was picked. What can't start is listed with why, and the rest starts.
  Discarding or archiving its thread lets go of an item.
- **An agent's item is found again by what it said and where it was**, so editing, reordering or
  renumbering the plan doesn't lose it. When several items could be it, the board shows the likeliest
  and a tick asks which one it is.
- **Ticking needs the user's word, every time.** The item is looked up again on the branch the work
  landed on, and one commit there changes its box and nothing else. Two ways:
  - **With Land:** "Tick M5.1 in PLAN.md once it lands", on by default, for a merge and only when the item
    is exactly what was sent. If that changed by the time it landed, nothing is ticked and the thread
    says why.
  - **Afterwards,** from the board or the Receipt: a dialog with the exact change. It also says what to
    look at first: the item was reworded, renumbered or moved, or has other notes; open sub-items are
    ticked with it; several items could be it, so pick one; or the work landed by pull request, so the
    tick is a local commit GitHub doesn't have until it's pushed.
- **It can't be ticked** while the plan has uncommitted changes in the folder that branch is checked out in,
  while something runs in that folder, or when the branch no longer has the plan, the item or the work.
  The dialog says which.
- **Leave it open** is the other answer. It writes nothing, and the item can be sent again.
- The board shows the file as the project folder has it, uncommitted edits included. Without Git it can
  be read but nothing can be sent. A chat has no plans.

### 2.24 Signing in to a provider [U2]

Claude Code, Codex and Cursor each have a sign-in of their own. Mythra runs that sign-in for the user, for
their own account and for an extra one alike (decisions/0024). It never sees a password, never signs out, never
uses an API-key login, and never changes who pays.

- **Only the user's click starts one:** **Sign in** on a provider that's signed out (Settings › Providers and
  setup), under a message that stopped because the provider refused the sign-in, and under the message box while
  its account is signed out. **Sign in again…** is on every account in Settings, also one that looks ready.
- **One dialog shows it.** The click opens the browser; the dialog waits and then says who is signed in. The
  login's terminal, or its link, is folded behind "Browser didn't open?" and opens by itself only when the login
  needs the user or failed.
- **"Signed in" means this sign-in finished:** the provider's login ended well, and a fresh check agrees.
- **Cancel, a failure or 10 minutes without an answer change nothing.** The sign-in there was stays, and the
  dialog says so.
- **Afterwards** the next message uses the new sign-in, without a restart. A run that's working finishes on the one
  it started with. Plan limits and models are read again.
- **A message that stopped on a refused sign-in isn't sent again by itself.** Messages still waiting in the queue go
  once the provider is ready, as always.

## 3. Alpha 1 scope

Windows only, installed as `com.mythra.code.beta` next to 1.x.

| In Alpha 1 | Not in Alpha 1 |
| --- | --- |
| Engine out of process; survives window close; idle exit; drain; crash recovery | macOS (M0.9, M1.9 Mac, M3.8) |
| Codex and Claude: streaming, approvals, questions, Stop, steer, queue, resume | Done criteria (M4.1) and staleness (M4.2) |
| Projects, trust, managed worktrees, shared folder lease | Try another approach (M4.3) |
| Snapshots, cumulative and per-run diffs | Reproduction checks (M4.4) |
| Checks: suggest, approve, run after stop, record against tree hash, detect mutation | Full Receipt and full Desk (M4.5–4.6) |
| Basic Receipt and Desk; Keep (reviewed commit); Discard; Mark reviewed | Second opinion (M4.7), Land (M4.8) |
| Hand off with editable briefing and stale-source refusal | Plans (M5) |
| Managed sub-agents across providers, roster, cascade stop | Other machine, phone, pairing (M6) |
| Run button, Find run command, Run panel with clickable links | |
| Optional terminal with clickable links | Automations and schedules (after 2.0) |
| Voice dictation | Cursor/ACP (2.1) |
| Agent Relay detection, Isolated switch, What this agent sees, Sync now | |
| Usage panel with estimated cost; spending limits | |
| `/mcp` tools: `mythra_report`, `mythra_show`, Run control, checks, sub-agent tools | |
| Visuals (charts, diagrams, HTML) and images in the conversation, sandboxed | |
| Tray counts, notifications, open in editor/terminal | |
| Chats without a project, in a private folder (M3.27) | |
| The new UI from the chosen design direction | |

Wire shapes for M4 features are already defined in `protocol.md` so that Alpha 1's schema needs no breaking
migration; their commands return `CAPABILITY_UNSUPPORTED` until built.

**Alpha 1 done means** this script works on the PC:

1. Add a Git project, trust it, accept a suggested check.
2. New thread on Codex in a managed worktree; the agent asks for an approval; answer it; it edits files.
3. Close the window mid-run; reopen; the run is still streaming; the queued follow-up waits, then runs.
4. The run ends; the check runs by itself; the Receipt shows files, diff, check result with tree hash, risk
   flags, and the agent's report separately.
5. Hand off to Claude with an edited briefing; Claude's run asks it to have two child agents (one Opus, one
   GPT) review the diff; the children's approvals go to Claude, not to you; Stop the parent and watch
   both children stop.
6. Press Run; click `http://localhost:<port>` in the output; it opens in the browser.
7. Dictate a message; open the terminal; click a file path; it opens in the editor.
8. Keep the attempt: a commit exists on `mythra/<slug>-A`, base branch untouched.
9. Usage shows both providers with estimated cost; "What this agent sees" lists each skill exactly once.
10. Kill the engine process during a send: on restart the run shows **delivery unknown** and nothing is
    resent until the user picks Retry.

---

## 4. Acceptance demo (judges 2.0; run at M4.9 and M6.7)

**Setup:** a repo with a known bug and a test that reproduces it. Pin criteria: the reproduction command and
one statement criterion.

| Step | Action | Pass condition |
| --- | --- | --- |
| 1 | Start attempt A (Codex). Try another approach → attempt B (Claude), same base. | Both running; Desk bucket 4 shows both under one task. |
| 2 | Close the app with both running. | Engine keeps both running. |
| 3 | Open the app on the **other computer** (M6.7; for M4.9, close it and open it again on the same machine). | Desk shows both attempts' current state within 5 s of connect. |
| 4 | Without opening either transcript, explain in **under 60 s**: which attempt fixed the bug, which one changed a test, what is still unverified. | Answerable from Desk + Receipts alone: reproduction result "Base failed · A passed · B passed, test removed"; `testsModified`/`testsDeleted` flag on B; statement criterion `unverified` on both. |
| 5 | Edit a file in attempt A's worktree. | A's command-criterion verdict and check results turn `stale` within 1 s; history still visible. |
| 6 | Repeat steps 1–4 in T3 Code. | Record time, mistakes and missing evidence for both apps in [`docs/research/acceptance-demo.md`](../research/acceptance-demo.md). |

---

## 5. Not planned (summary)

See PLAN §1 "Not planned" for the authoritative list: no editor/file browser; no crews or workflow
language; OpenRouter/LM Studio/custom endpoints only via the user's own Codex config; providers own sign-in
(Mythra refuses ambiguous billing); no automatic second opinions, no Race at dispatch, no hidden provider
names; no theme editor, language servers, spell check, preference learning, i18n, Linux, Intel
Macs, home-made LAN discovery or pairing crypto, or native mobile app. Adding anything outside the plan
needs a deferral or Morgan's sign-off in `docs/decisions/`.

No telemetry, with one exception: the anonymous usage counts
([0023](../decisions/0023-anonymous-usage-counts.md), [0024](../decisions/0024-always-on-counts-and-sign-in-again.md)).
They have no off switch. Settings › Privacy says why and lists what is sent and what never is; setup says it in one
sentence, with the same lists behind **What's shared**.

- **What is sent** is `UsageReport` (`packages/protocol/src/usage-report.ts`), once per install and UTC day the app
  was used, after that day is over: a random install ID, the day, the version and channel, the OS with its major
  version, the processor type, and how many turns ran on each provider and model.
- **A model that isn't known to be public** counts as `other`: a custom endpoint's or a fine-tuned model's name can
  hold a company's.
- **Someone who had turned them off in 2.0.0** counts from the update on. No turn from before it is counted.
- **Nothing goes before the first-run setup** was finished or left, since that's where a new user is told.
- **The server** is `services/usage`. Dev, staging and perf builds never send to it.
