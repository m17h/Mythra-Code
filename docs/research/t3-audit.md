# T3 Code audit (M0.11)

What T3 Code does today, and for each area whether Mythra 2.0 **matches** it, **beats** it, **defers** it or
**skips** it on purpose. Verdicts follow [PLAN.md](../rebuild/PLAN.md). Where they disagree, PLAN.md wins.

**Sources (2026-12-19):**
- `pingdotgg/t3code` `main` at `f04f0d9`, server and desktop `0.1.17`, read from a shallow clone that has
  since been deleted.
- The installed app on this PC: `%LOCALAPPDATA%\Programs\t3code`, "T3 Code (Beta)" `0.1.11`. It's Electron
  with a separate `server.asar` of about 266 MB. Its server already has the same delegation model: the
  `delegated_task.completion-delivery` commands and the "Completion wakes this thread" text are both in it.
- The coordinating agent of this project runs inside T3 and uses its tools. Its observed behavior matches the
  source.

The sub-agent design itself is in [docs/spec/subagents.md](../spec/subagents.md). Section 3 below covers only
how T3 does it.

---

## 1. Summary

T3 is a capable **control plane for many agent harnesses**: ten-plus providers, desktop, web and mobile
clients, remote environments, and a very large tool surface given to agents. Its weaknesses, the ones Mythra
is built to beat, are these:

- **The unit of work is a conversation.** To know whether something is done, you read threads.
- **"Verified" means the agent said so.** There's no evidence that the host collected itself, and no
  staleness.
- **Size.** `Orchestrator.ts` is 20,637 lines, `ProjectionStore.ts` is 13,968, and `OrchestratorMcpService.ts`
  is 4,532. Behavior is spread across reducers, reactors and prompt text. Many rules live only in the
  instructions given to agents ("Don't poll it", "never `t3_thread_interrupt` on a `childThreadId`").
- **Breadth over depth.** It has around 80 MCP tools, ten providers, issue trackers, devices, widgets,
  workflows and guest links. Each one adds quirks to the prompts and to the code.

---

## 2. Feature audit by area

Verdicts: **Match** (2.0 must do at least this), **Beat** (2.0 does it better, as described), **Defer**
(planned after 2.0), **Skip** (deliberately not built).

### 2.1 Architecture and state

| T3 feature | Verdict | Notes for Mythra |
| --- | --- | --- |
| A server separate from the clients. The desktop bundles it, and it survives client restarts. | **Match** | PLAN §2: an engine sidecar that survives the window closing, `engine.json` and `/health`. |
| Event-sourced commands. Events, projections, command receipts and outbox effects commit in **one transaction**, and are published after commit. | **Match** | Copy the shape: command → rows + receipt + change record + effect intents in one transaction. |
| An effect worker that runs side effects after commit, in **lanes by kind**, so a hung provider call can't hold up Stop. One thread's effects still run in order. | **Match** | Thread actors plus a separate "control" lane for Stop, interrupt and approvals. |
| Deterministic IDs derived from the command ID (child thread, task node and message IDs come from `commandId`). | **Match** | This is how a retried command returns the same child. Use it for delegation. |
| A bounded event replay window, so projections can't be rebuilt from the log. | Skip | Mythra's rows are the truth. The change log is for subscriptions only. |
| Turn end and settlement (checkpoint, diff, PR sync) as separate milestones. | **Match** | The Receipt is computed after the run ends. A run reads as `completed` before checks settle. |
| Checkpoints as hidden Git refs that never touch the branch. | **Match** | PLAN §2 snapshots: a temporary index and private refs. |
| Capabilities, not provider names, drive the UI and orchestration. | **Match** | PLAN §2 provider layer. |
| Effect TS throughout. | Skip | PLAN: plain TypeScript with Zod. |

### 2.2 Providers

| T3 feature | Verdict | Notes |
| --- | --- | --- |
| Claude via the Agent SDK, and Codex via app-server. | **Match** | M2 and M3. |
| Grok, Antigravity, OpenCode, Kiro, Pi, Muse, fx, Cursor and generic ACP. | Defer / Skip | Cursor and ACP come in 2.1. The rest aren't planned. |
| Multiple accounts per provider (`CLAUDE_CONFIG_DIR`, Codex shadow homes). | Skip for 2.0 | D1 uses Morgan's own setup. The billing source is shown, and ambiguous billing is refused. |
| Switching provider or model mid-thread, with portable context handoffs. | **Beat** | M3.7 Hand off gives an editable, deterministic briefing, refuses a stale source, and forks at a named snapshot. |
| Importing existing Claude, Codex and Pi sessions. | Skip | Only 1.x data is imported (M7.1). |
| Idle compaction before the prompt cache expires. | Skip | Out of scope. |
| Provider usage-limit classification and continuation after a limit. | **Match** | M3.3. |

### 2.3 Threads, composer and timeline

| T3 feature | Verdict | Notes |
| --- | --- | --- |
| Queue, steer and restart while the agent works. | **Match** | M2.9, using PLAN's send states. |
| Queues bound to their context. | **Beat** | PLAN rechecks the context at dispatch and holds the queue on any change. T3 holds queues only in some cases. |
| Prompt stash, recalling a prompt, editing an earlier prompt, rewind. | Skip (stash, recall); later (rewind) | Rewind needs snapshot plus conversation coordination. Not in 2.0. |
| `@thread` and `@model` mentions, `#PR`, `/goal`. | Skip | Feature budget. |
| Side chats, popping a thread out, thread groups, pin, settle, snooze, archive. | **Beat** with the Desk | The Desk replaces settle and snooze triage. Archive is kept. |
| A work log, Zen mode that hides tool calls, screen-reader announcements. | **Match** (work log) | M2.8 condensed run plus the Work log. |
| Reading replies aloud, SnapShots, inline HTML renders, MCP Apps. | Skip | Not planned. |
| Voice input (on-device, environment or cloud). | **Match** (cloud only) | M3.10, with Morgan's own OpenAI or OpenRouter key. |

### 2.4 Permissions

| T3 feature | Verdict | Notes |
| --- | --- | --- |
| Four runtime modes: Supervised < Auto-accept edits < Auto < Full access, with provider fallbacks. | **Match** | Mythra's ladder adds **read-only** at the bottom (see subagents.md §5.2). T3 has no true read-only mode: its narrow modes pause for approval. |
| Child agents capped at the parent's mode. An agent's own mode option is refused below Full access. | **Match** | subagents.md §5. |
| Remembered approvals for T3's own tools ("Always allow in this project"). | Skip | Mythra's tools are few, and the privileged ones don't exist (PLAN §2). |
| Prompting on git push hooks below Full access. | Skip | No PR tool in 2.0. Land comes later (M4.8). |
| Managed policy (GPO, profiles). | Skip | Single user. |

### 2.5 Git, diffs and files

| T3 feature | Verdict | Notes |
| --- | --- | --- |
| Worktree threads, multi-repo folders, custom worktree layouts. | **Match** (single repo) | M2.4. Multi-repo projects are skipped. |
| Turn diffs, branch comparisons, a commits view, inline review comments. | **Match** / **Beat** | Per-turn and cumulative diffs (M2.5). Comments pinned to diff lines come in the Receipt (M4.5). |
| A file editor and a workspace file browser. | Skip | PLAN: no IDE features. |
| Checkpoint restore and rollback coordinated with the provider conversation. | Defer | Hand off from a snapshot covers the main need. |
| One-click PRs, stacks, PR watching that wakes the thread, seven forge providers, Linear and Jira. | Skip (2.0); **Beat** later (Land) | M4.8 Land uses `gh` only. Watching PRs isn't planned. |
| "Verified" meaning the agent claimed it. | **Beat** | This is Mythra's thesis: checks the engine runs itself, Receipts, staleness (M2.10, M4). |

### 2.6 Orchestration and sub-agents

| T3 feature | Verdict | Notes |
| --- | --- | --- |
| `delegate_task` to any provider and model, with shared or worktree isolation and async or wait. | **Match** | subagents.md. |
| Child threads linked to the parent, a roster, the side panel, steering a child. | **Match** | M3.12. |
| Completion wakes an idle parent, or is steered into a running one. | **Match** | Copy the delivery state machine, simplified (subagents.md §4). |
| A worktree child starts from the parent's **HEAD**, so uncommitted edits stay out. | **Beat** | Mythra starts the child from the parent's **snapshot**, uncommitted edits included, by default. |
| A child's result is its last assistant message. | **Beat** | The child's `mythra_report` (structured) plus its Receipt. The last message is only a fallback. |
| Delegation to a linked machine (remote child). | Defer | The data model reserves the fields. Needs Morgan's call (subagents.md §11). |
| Adaptive launch pacing per account on 429s (`DelegateLaunches`). | **Match** | subagents.md §6. |
| No hard limit on depth or fan-out; "start no subagents" is only an instruction. | **Beat** | Limits are enforced, and the delegate tool is hidden at maximum depth. |
| No cost or scope notice before a paid child. | **Beat** | PLAN: show the cost source and scope before a paid launch. |
| Provider-native sub-agents (Claude `Agent`, Codex `spawn_agent`) shown as read-only child threads. | **Match** (read-only activity) | M3.2. |
| Workflows (durable multi-stage TypeScript, Labs), `t3_workflow_stop`. | Skip | PLAN: no crews or workflow language. |
| Top-level threads created by agents (`t3_thread_launch`, `create_threads`). | Skip | Plans dispatch work instead (M5). |
| Scheduled tasks and webhooks. | Defer | After 2.0. |
| Outside agents connecting over MCP with PKCE OAuth, and `t3 thread` scripting. | Skip | The `/mcp` surface is per run and only for Mythra's own agents. |

### 2.7 Remote, mobile and access

| T3 feature | Verdict | Notes |
| --- | --- | --- |
| T3 Connect relay, LAN and Tailscale pairing, desktop-managed SSH, multi-route failover. | **Match** (Tailscale Serve and SSH -L only) | PLAN §2: no home-made pairing crypto or LAN discovery. |
| Scoped sessions, narrowing-only delegation of scopes, DPoP binding. | **Match** (scoped, revocable device tokens) | M6.1. DPoP is skipped. |
| Native iOS and Android apps, Live Activities, widgets, push. | Skip / Defer | Phone web view; Web Push after 2.0. |
| Guest links for sharing a live thread. | Skip | |
| Moving a thread to another machine (`t3_thread_handoff`). | Defer | M6 drives a remote engine from the UI. It doesn't move threads. |

### 2.8 Workspace tools

| T3 feature | Verdict | Notes |
| --- | --- | --- |
| Integrated terminals with clickable links. | **Match** | M3.13. |
| Project actions (`t3.json` scripts: setup, dev, settle). | **Beat** | The Run button, "Before each run" and "Find run command" (M2.13, M3.9). Agents can drive Run. |
| A built-in preview browser with agent automation, recordings and cookie import. | Skip | |
| Devices (simulators and emulators). | Skip | |
| Secrets (1Password, in-thread secret cards). | Skip | PLAN: Mythra stores only the voice key. |
| MCP servers and skills through settings, plus an MCP gateway. | **Match** through Relay | D1: native loading, with "What this agent sees" (M3.6). |

### 2.9 Usage, operations and settings

| T3 feature | Verdict | Notes |
| --- | --- | --- |
| Token and cost tracking, custom prices, pooled subscription quotas. | **Match** | M3.14. |
| Spending limits. | **Beat** | T3 has none. Mythra has them for API keys only (M3.15). |
| A background service, keep-awake, diagnostics, `t3 doctor`, `t3 trace`. | **Match** (background engine) | Idle exit and "Keep running in background" (PLAN §2). |
| Stable and nightly tracks, restart continuation. | **Match** (stable and beta) | PLAN §4. |
| Themes, custom CSS, i18n, telemetry. | Skip | PLAN: not planned. |

---

## 3. How T3 implements managed sub-agents

### 3.1 How agents get the tools

- **An MCP server inside T3's own HTTP server** at `http://127.0.0.1:<port>/mcp`
  (`apps/server/src/mcp/McpHttpServer.ts`). It's a Streamable HTTP MCP server built with Effect's `Toolkit`.
- **A credential for each provider session** (`McpSessionRegistry.issue`):
  - The token is 32 random bytes, base64url, handed to the provider as `Authorization: Bearer …`.
  - **Only the SHA-256 hash is stored**, in memory.
  - The token maps to a scope: environment, thread ID, provider session ID, provider instance, a
    `subagent` flag and a capability set (`orchestration`, `worktree`, `preview`, `device`,
    `background-wait`, …).
  - It expires after **24 hours idle**. Idle time is the larger of the wall-clock and monotonic elapsed times,
    so stepping the clock back can't extend it.
  - It's revoked when the provider session or thread ends.
  - Preparation is serialized **per thread** with a keyed lock, so two concurrent rotations can't revoke each
    other's credentials.
- **Injection:**
  - **Claude:** `mcpServers["t3-code"] = { type: "http", url, headers: { Authorization }, timeout: 65 min }`,
    plus `allowedTools` set to the T3 wildcard.
  - **Codex:** a config override `mcp_servers.t3-code = { url, http_headers, tool_timeout_sec: 3900 }`.
    There's also a second registration with the header `t3-direct-tools: 1`, which exposes only
    `delegate_task` and `t3_thread_wait`. Codex "Code Mode" otherwise runs blocking calls as nested calls
    that the model keeps polling.
  - **ACP and others:** environment variables and a stdio bridge.
- **The tool's own blocking timeout (45 s) is far below the provider's tool timeout (65 min).** A wait
  therefore never trips the provider's timeout.
- **The tools come with instructions.** `orchestrationInstructions.ts` adds about 3 KB of rules to the
  system or developer prompt. Codex truncates entries over 4,000 bytes, so each section stays under that.
  The core rules:
  - use native sub-agents for children on the same provider and model;
  - call `orchestrator_capabilities` before the first delegation;
  - follow `next` and never poll;
  - as a child, start no sub-agents.
- Claude defers MCP tools behind ToolSearch, so key tools carry `_meta["anthropic/alwaysLoad"] = true`.

### 3.2 Data model and lineage

- **`thread.lineage`** holds `parentThreadId`, `relationshipToParent` (`fork` or `subagent`) and
  `rootThreadId`. Sub-agent threads never appear in thread lists (`isListedThreadLineage`).
- **A task is an `OrchestrationV2Subagent` row on the parent thread.** It's also an execution **node**
  (`kind: subagent`) under the parent run's root node, and a `subagent` **turn item** in the parent's timeline.
  - Its `origin` is `app_owned` for `delegate_task` and `provider_native` for native sub-agents.
  - It holds `childThreadId`, the prompt, title, model selection, `executedModel`, status
    (`idle`, `pending`, `running`, `waiting`, `completed`, `failed`, `cancelled`, `interrupted`) and `result`.
  - It holds `completionWake` (`always` or `settled_only`), `completionDelivery { state, observedByRunId }`
    and `cancelledRunId`.
- **The parent run holds a `delegatedCompletion` cohort:** `disposition` (`open`, `stopped` or `disposed`),
  `nextGeneration`, and `delivery { generation, messageId, taskIds }`.
- **A follow-up `t3_thread_send` to a finished child** starts a new run in the same child thread under a
  **new task ID**. The child run's `delegatedTaskId` links it.
- **A result is stored twice:** as the task's `result` text, and as a `subagent_result` **context transfer**
  (child to parent, with its source run and turn item).

### 3.3 How a result gets back to the parent

1. **The command.** `delegate_task` dispatches `delegated_task.request`.
   - In the same transaction this creates the child thread, task node, task row, turn item and the child's
     first run.
   - Async calls get `completionWake: "always"`. Wait calls get `"settled_only"`.
2. **The child finishes.** The task gets its terminal status and result, `completionDelivery` becomes
   `pending`, and the delivery planner reserves a **wake message**. The wake gets a new generation, a
   pre-allocated message ID, and every task that's terminal and pending.
3. **The wake.** `ProviderContinuationService` dispatches the wake as `message.dispatch`, with
   `createdBy: agent`, `creationSource: server` and `dispatchMode: queue_after_active`.
   - If the parent has a running turn, every task's wake is `always`, and the provider can steer without
     interrupting tools, the dispatch becomes **`steer_active`**. The result arrives mid-turn.
   - Otherwise it's **queued after the active turn**. **If the parent is idle, this starts a new parent turn.**
     That's how an idle parent is woken.
4. **The wake text** inlines each result up to **16,000 bytes in total**. Anything over that becomes a
   pointer: "Use task_status with taskId X to read the result."
5. **Acceptance.** When the provider accepts the wake, the claimed tasks become `delivered`. Siblings that
   finished meanwhile are reserved for the next generation.
   - Delivery is **at least once**: the message ID is reused if the receipt is lost
     (`isUndeliveredMailboxSteer`).
6. **Acknowledgement.** Reading a terminal result with `task_status` or `t3_thread_read` moves the task to
   `acknowledged`, which takes it out of any pending wake.
7. **Wait mode.** `mode: "wait"` blocks for at most 45 s.
   - If the call ends without a terminal result (a timeout or a cancelled call), an `onExit` finalizer
     **upgrades the wake to `always`**, so the result still arrives later.
   - A question or approval ends the wait early.
8. **Questions and approvals.** A child's question also wakes the parent (`DelegatedTaskQuestionReactor`,
   "Delegated task X is blocked on a question…"). The parent can answer questions with `t3_pending_request`.
   Approvals show in the parent's UI with the child's name.

### 3.4 Targets, isolation and inheritance

- **The target** is `{ providerInstanceId | driverKind, model, options, environmentId?, projectId? }`. It's
  resolved against the live provider catalog. A target in a linked environment runs as an ordinary thread
  there.
- **`isolation: "worktree"`:**
  - The child's worktree starts from the parent checkout's **HEAD commit**, or from the branch name if it
    still points there. **Uncommitted edits stay out.**
  - The commit must exist in the project root's repository, or the call is refused.
- **`isolation: "shared"`** is the default. The child works in the parent's folder, with no lock.
- **Permission inheritance** (`delegatedTaskModes.ts`):
  - The ranks are `approval-required` 0, `auto-accept-edits` 1, `auto` 2, `full-access` 3.
  - Asking for more than the parent's mode is refused with `runtime_mode_escalation_denied`.
  - An *inherited* mode the target doesn't offer steps down. An *explicitly requested* one is refused.
  - Interaction mode (`plan` < `default`) follows the same rule.
  - A provider's own "mode" option can be set only by a full-access caller.
- **Messaging other threads:** `t3_thread_send` reaches only threads whose modes are within the caller's.
  If a user raised a child's mode, its parent can no longer send to it or cancel it.

### 3.5 Cancellation, Stop and limits

- **`task_cancel`** first checks that the whole subtree can be stopped (the mode check runs recursively), then:
  - disposes the completion delivery;
  - stops the child thread: interrupts it and holds its queue;
  - recurses into its tasks.
  - A finished task keeps its result.
- **Stop on the parent** interrupts its run and queues a `delegatedTasksStop` effect.
  `ThreadManagementService.stopDelegatedTasks` walks the tree depth-first, sending `thread.stop` to each child
  with `stopDelegatedTasks:false` and then recursing.
  - The cohort is marked `stopped`. The parent's next turn gets a "Stop note" listing what the Stop
    interrupted.
- **Archiving** is refused while delegated tasks are active.
- **Limits:**
  - prompts up to 120,000 characters;
  - tool responses capped at 30,000 bytes;
  - waits up to 45 s.
  - Launches are paced **per provider account** with AIMD-style backoff on 429s and overloads (up to 24
    launches in the recovery window, about 2 s of backoff). This gates launches only. It never holds a permit
    for the life of a waiting parent.
  - **There's no hard depth or fan-out limit.**
- **Engine restart:** delegated task rows stay open, and each child thread reconciles on its own. Results
  then flow through the normal delivery path.

### 3.6 UI

- In the thread, expanding the work duration lists its sub-agents, with **Show more** and **Show less**.
  Selecting one opens its timeline in a right-panel tab by default; `Ctrl`-click opens it in the main view.
  There's a setting for which.
- **`ThreadSubagentsPanel`** and **`ThreadRelationshipsControl`** show lineage: parent, children, and
  "delegated from" a remote machine.
- A delegated child has its own composer and can be steered. Native sub-agents are read-only.
- Child approvals show in the parent conversation, labelled with the child's name.
- Mobile has an "Agents" sheet.

---

## 4. Architecture worth copying

1. **One transaction for each command,** covering rows, a receipt and effect intents, with effects run after
   commit and their results fed back as commands. An acknowledgement means "intent committed", nothing more.
2. **Deterministic child IDs derived from the command ID,** plus a `clientRequestId` turned into a stable
   command ID. A retried `delegate_task` returns the same task instead of launching a second child.
3. **A hashed, in-memory MCP credential for each session,** scoped to a thread and capability set, with
   idle expiry based on both clocks, and revoked when the session or thread ends.
4. **A blocking wait far below the provider's tool timeout** (45 s against 65 min), with a finalizer that
   turns any unfinished wait into a guaranteed later wake.
5. **One delivery mechanism for idle and running parents:** a server-created queued message that becomes a
   steer only when the provider can take one without interrupting tools.
6. **Acknowledgement suppresses a duplicate wake.** If the agent already read the result, it isn't told again.
7. **Mode resolution as a pure function**, with a table of cases: inherit and step down, refuse an explicit
   escalation, refuse an agent's own mode below full access.
8. **A cancel checks the whole subtree before stopping anything.**
9. **Launch pacing per account**, separate from the concurrency limits.

## 5. Pitfalls to avoid

1. **Rules that live in the prompt instead of the engine.** "As a child, start no subagents", "don't poll"
   and "use task_cancel, not interrupt" are all prompt text. Mythra enforces these in the engine: the
   delegate tool is hidden at maximum depth, and interrupting a child thread is routed to cancel.
2. **A delivery state machine that's too clever.** T3 has cohorts per parent run with generations,
   `reopenedAfterStop`, five delivery states, and follow-up tasks that reuse a child thread. Mythra keeps one
   mailbox per parent thread and four task delivery states (subagents.md §4).
3. **Worktree children that silently drop the parent's uncommitted edits.** It surprises agents, and T3's
   prompt has to tell them to paste `git diff --binary` patches. Mythra starts the child from a snapshot.
4. **The result is whatever the last assistant message said,** including "I'll now…" text when a run ends
   early. Mythra prefers `mythra_report` and marks a fallback as a fallback.
5. **No cost visibility at launch.** "Have two Opus agents review this" can quietly bill an API key.
6. **Unbounded fan-out and depth,** limited only by 429 pressure.
7. **About 80 tools on one MCP surface,** plus workarounds for each provider: ToolSearch deferral, Codex Code
   Mode direct-only registrations, OpenCode sending JSON as strings. Mythra's `/mcp` stays at fewer than ten
   tools, and each workaround gets a quirk ID.
8. **Giant modules.** PLAN's size limits (warn at 400 lines, fail at 600) apply to delegation from day one:
   the tool handlers, delivery planner, launch service and cascade are separate modules.
9. **Wakes that start paid turns after an engine restart without anyone deciding.** T3 continues to deliver.
   PLAN forbids silent replay, so Mythra puts pending deliveries from before a restart on the Desk
   (subagents.md §4.6).
