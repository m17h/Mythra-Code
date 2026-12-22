# Glossary

Terms the plan, specs and code share. When the specs define a term more precisely, the spec wins
and this entry links to it.

**Attempt.** One try at a task. It owns a checkout (a managed worktree by default) and a chain of
provider sessions. A task can have several attempts side by side, told apart by a letter: *Try another
approach* starts B from the files A started from, and handing A off makes A2.

**Chat.** A thread with no project of the user's (decisions/0010). It works in a private folder
Mythra makes for it beside the state folder, has no project tools (Run, checks, terminal,
worktrees, Keep, Land), and is listed under **Chats** in the sidebar. The engine keeps chats in
one built-in *chats project* per host (`builtin: "chats"`, [protocol.md §5.3a](spec/protocol.md)).

**Checks.** Commands Mythra runs itself after an agent stops, approved by Morgan and stored with
their input hashes. *Candidate checks* run in the attempt's own worktree. *Reproduction checks* fail
while a problem is there: they run on the base and on the attempt, each in a disposable tree, with
the scripts as they were approved ([lifecycle.md §9.1](spec/lifecycle.md)).

**Checkout lease.** The rule that a thread has at most one active run, and a physical folder at
most one writer. Checked by resolved path, so junctions and symlinks count.

**Continuity values.** The 1.x identity values that let 1.x auto-update into 2.0: identifier
`com.kiwi.harness`, product name, binary name, updater keys, `latest.json` endpoint, NSIS
`currentUser`. Never change them.

**Delivery state.** Whether a send reached the provider: *never sent*, *accepted* or *delivery
unknown*. Unknown freezes dependent work and asks Morgan; nothing is replayed silently.

**Desk** (shown as **Inbox** in the UI, decisions/0008). The home screen: a queue of what needs Morgan across both machines, in order: questions
and approvals, failed checks, attempts ready to review, then running work.

**Disposable tree.** A throwaway copy of exactly one snapshot, made for one run and deleted after it.

**Done criteria.** Sentences, commands or manual checks pinned to a task. Versioned and inherited by
every attempt. Only Mythra's own observations or Morgan's explicit sign-off satisfy one. Each has a
*verdict* per attempt.

**Engine (`mythra-engine`).** The TypeScript process on Node 24 that owns all state and runs all
work. It outlives the window. Every UI is a client of it.

**Hand off.** Continue an attempt on the other provider from a named snapshot, with an editable,
deterministic briefing.

**Keep / Land.** *Keep* records the choice and makes a reviewed commit on the attempt branch. *Land*
(one button, decisions/0010) merges a kept attempt into your branch, or pushes it and opens a pull
request, after the project's checks pass; then it cleans up the worktree. Neither happens implicitly.

**Plan.** A Markdown file of a project with checkbox items, like this repo's `PLAN.md`. Mythra shows it
as a board, sends its items to agents and writes nothing to it but an item's tick
([product.md §2.23](spec/product.md)).

**Plan item.** One checkbox entry of a plan with everything indented under it, named by its ID (`M5.1`)
when it has one. Sending it makes a task with its own worktree. *Ticking* it, after its work landed,
is one commit on your branch, and always your decision.

**Project.** A folder.

**Quirk.** A known, specific provider or platform behaviour that code must handle, registered with
an ID in `docs/providers/*.md` and cited in code as `// quirk: ID`.

**Receipt.** What a finished run produced: outcome, files changed, checks with results, risk flags,
and the agent's own report kept visibly separate. Goes **stale** when the files change.

**Relay (Agent Relay).** Morgan's app that syncs skills and global instruction files across machines.
Mythra only reads it.

**Run.** Overloaded; say which one.
- *A run* (domain): one send to an agent, from dispatch to a terminal state. Each produces a Receipt.
- *Run* (feature): the per-project saved Run command, its button and its Run panel.

**Shell.** The thin Tauri 2 desktop app: window, tray, updater, notifications, deep links, engine
bootstrap.

**Snapshot.** A recorded tree state, made with a temporary Git index and private refs. Never touches
`HEAD`, the user's index or ignored files.

**Sub-agent (child thread).** An agent started by another agent during its run, on any provider and
model, through Mythra's tools. Linked to its parent, inherits its permission ceiling, and stops when
the parent stops.

**Task.** A request plus its pinned done criteria, anchored to a starting snapshot. An ordinary chat
is a task with one implicit attempt and no criteria.

**Verdict.** What was found for one done criterion on one attempt, bound to the exact files it judged and
to the criterion's version. Goes *stale* when either changes, and is never deleted. A check run makes one
(passed or failed); so does Morgan's *sign-off*, or an *override*: accepting a failure, with a reason. An
override never counts as a pass ([protocol.md §5.4](spec/protocol.md)).

**`mythra-spawn`.** The small Rust helper that owns provider process trees (Job Objects on Windows,
process groups on macOS).
