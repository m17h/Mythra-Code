# Thread launch and follow-ups (M3.19)

An agent can start a **new top-level thread** in its project and have Mythra **follow up**: wake the
launching thread with the launched thread's outcome when a condition is met. Sub-agents
([subagents.md](subagents.md)) stay the tool for work the parent waits on; a launched thread is separate
work that Morgan sees in the sidebar, can open and work in, and that runs on its own.

This spec owns the engine side: the agent tools, the records, the conditions, the wake and the Desk
entries. The UI half of M3.19 (drawing them, the launch card) is not built yet; §8 lists what it needs.

**Words used here:**
- **launcher**: the thread whose run called `mythra_thread_launch`.
- **launched thread**: the top-level thread it created (`Thread.lineage.kind = "root"`).
- **follow-up**: a record owned by the launcher (its **owner**) that watches one thread (the **watched**
  thread) and fires once when its condition is met.

## 1. Rules

- A launched thread is an ordinary thread: its own task, checkout and history, in the sidebar, usable by
  Morgan. Only the `thread_launches` row links it to its launcher.
- **A launched thread is Morgan's, so its approvals and questions stay with him.** It's a top-level
  thread, not a sub-agent: its requests go on the Desk and to notifications like any other thread's, and
  the launcher agent can't answer them. Only a delegated child's requests go to its parent agent
  (decisions/0006, subagents.md §4.5).
- A follow-up fires **at most once** (I-F1) and its result reaches the owner as one engine-authored message,
  through the same wake machinery as child results (subagents.md §4).
- Conditions are evaluated **in the engine**: on turn changes and on clock-port timers. No UI timer
  decides anything.
- Nothing is replayed silently: a follow-up found due during engine recovery fires **late** and its wake is
  **held** for Morgan to deliver or dismiss (as I-C5 does for child results).
- Morgan or the owning agent can cancel a follow-up until its wake goes out.
- Limits are enforced by the engine from the project's policy (§6), never by the prompt.

## 2. Agent tools

Served by `/mcp` with the delegation tools (subagents.md §2.1: same per-session credential, same
`parent_not_active` rule for mutating tools, same error body). Schemas live in
`packages/protocol/src/mcp/followups.ts`; fixtures in `packages/protocol/fixtures/mcp/followups/`.

| Tool | Access | What it does |
| --- | --- | --- |
| `mythra_thread_launch` | mutate | Create a top-level thread, in the project or as a chat, on a brief, optionally with a follow-up. |
| `mythra_followup_create` | mutate | Add a follow-up on a thread this thread launched. |
| `mythra_followup_list` | read | This thread's follow-ups (open by default) and its limits. |
| `mythra_followup_cancel` | mutate | Cancel one of this thread's follow-ups. |

The instructions block (subagents.md §2.4) gets two lines at depth 0 pointing at `mythra_thread_launch`, and at
`mythra_thread_find` and `mythra_thread_read` for the user's other threads. All four tools are offered to
top-level agents only, in projects and in chats; a sub-agent that calls one anyway is refused.

### 2.1 `mythra_thread_launch`

```ts
input: {
  brief: string;                          // 1..120,000 chars; the launched thread's first message, verbatim
  title?: string;                         // default: the brief's first line, cut to 80 chars
  where?: "project" | "chat";             // default: like the launcher. "project" from a chat is `refused`
  target?: { providerId?; model?; effort? };   // default: the launcher's binding (subagents.md §2.3 rules)
  isolation?: "shared" | "worktree";      // default: worktree in a Git project, else shared.
                                          // Without a commit: shared, with a note; an asked-for worktree is isolation_unavailable.
                                          // A chat always gets a folder of its own: isolation_unavailable if set
  base?: "snapshot" | "head";             // worktree base; default snapshot of the launcher's checkout
  access?: "inherit" | McpAccess;         // never above the launcher's ceiling
  followUp?: { when: "finished" | "after_delay" | "checks_passed" | "none";
               delayMinutes?: 1..1440; note?: string /* ≤ 2,000 */ };   // default: the project's (§6)
  clientRequestId?: string;               // reuse to retry the same call
}
result: LaunchView = { launchId; threadId; link; title; target; isolation; checkoutPath; access; billing;
                       followUp: FollowUpView | null; notes: string[]; next }
```

Checks, in order: a running turn owned by this session; depth 0 (sub-agents can't launch: `depth_limit`);
the policy (§6: `launch_disabled`, `depth_limit` for the launch chain, `run_launch_limit`,
`followup_limit`); the place (`followups/place.ts`); the target (as for `mythra_delegate`); a paid target under the opt-in `delegation.paidLaunch:
"confirm"` is `refused` (launch approval exists only for children so far; the `next` suggests a
subscription target or `mythra_delegate`). Under the default `notify` (decisions/0006 §5) a paid launch
goes ahead; access within the ceiling; isolation available.

**A launched thread is an ordinary thread** (I2, decisions/0022): it's in the sidebar, the user can work in it,
its own requests go to the user, and at depth 0 its agent can have sub-agents of its own. Launched as a chat, it's
in the chats project, in a new private folder (`LaunchView.isolation: "folder"`). `ThreadSnapshot.launchedBy` says
which thread started it, and that thread's `launches` list it.

One transaction writes the thread, its task, its checkout (a pending worktree, or the launcher's checkout
when shared), its first turn (origin `delegated`, the brief as input), the `thread_launches` row and the
follow-up. A worktree is created after the commit and the first turn waits for it. A shared launch waits for
the launcher's checkout lease like any other writer, so it usually starts when the launcher's turn ends;
`notes` says so.

Idempotency: the command id is `sha256("launch\0" + launcherThreadId + "\0" + (clientRequestId ?? callId))`.
A retry with the same `clientRequestId` returns the stored launch; different arguments are
`idempotency_conflict`.

### 2.2 `mythra_followup_create`

`{ threadId, when: "finished" | "after_delay" | "checks_passed", delayMinutes?, note?, clientRequestId? }` →
`FollowUpView`. `threadId` must be a thread the caller launched or one of its sub-agents (else
`outside_subtree`). Counts against `maxPending` (`followup_limit`). A `finished` follow-up on an idle thread
waits for its **next** run to end; on an archived thread it fires at once.

### 2.3 `mythra_followup_list`, `mythra_followup_cancel`

`list { status: "open" | "all" }` → `{ followUps: FollowUpView[], limits: { open, maxOpen, agentsMayLaunch } }`,
newest first, at most 50. `cancel { followUpId, reason? }` → `{ followUpId, status }`; another thread's
follow-up is `not_found`; one whose wake already went out is `invalid_state`.

`FollowUpView` = `{ followUpId, threadId, link, threadTitle, when, dueAt, note, status, firedAt,
outcome: { threadStatus, lastRunStatus, summary, source: "report" | "last_message" | "failure" | "none",
truncated } | null, next }`.

### 2.4 Reading and messaging a launched thread

`mythra_thread_read` accepts any of the user's threads (subagents.md §2.3); `mythra_thread_send` accepts a thread
the caller launched (and its sub-agents) as well as its own subtree. A send to a launched thread is a plain message: steer when it's running and
steerable, queue when busy, start a run (origin `delegated`) when idle. It creates no task and the child
limits don't apply; Morgan's access ceiling still does (`outside_ceiling`).

## 3. Data model

Store migration v3 (`packages/core/src/store/schema/v3-follow-ups.ts`):

- `thread_launches`: `id` (`lch_` + 26 hex chars of the command id), `command_id` (unique), `digest`,
  `project_id`, `launcher_thread_id`, `launcher_turn_id`, `thread_id` (unique), `chain` (1 for a thread
  Morgan started, +1 per hop), `follow_up_id`, `created_at`.
- `follow_ups`: `id` (`fup_` + 26 hex chars), `rev`, `command_id` (unique), `digest`, `project_id`,
  `owner_thread_id`, `owner_turn_id`, `thread_id`, `launch_id`, `condition`
  (`finished | after_delay | checks_passed`), `after_turn_seq` (finished), `due_at` (after_delay), `note`,
  `status`, `cancelled_by`, `fired_at`, `fired_late`, `outcome_json`, `delivery`, `wake_id`, `created_at`,
  `ended_at`. CHECK constraints tie each condition to its field and `status` to `fired_at`/`cancelled_by`.
- `parent_wakes.follow_up_ids`: the fired follow-ups a wake delivers, next to `task_ids`.

Wire (protocol.md §5.7a): `FollowUp` and `ThreadLaunch` entities; `ThreadSnapshot.followUps` (owned or
watched; open plus the last 20 ended), `.launches` (threads it launched) and `.launchedBy`; upserts go to
both threads' `thread` topics. Commands: `followUp.cancel` (Morgan; any follow-up). Queries: `followUp.list`.

## 4. Lifecycle

| # | From | Event | To | Effect |
| --- | --- | --- | --- | --- |
| FU1 | — | launch or create | `waiting` / `none` | `afterDelay`: arm a timer for `dueAt` |
| FU2 | `waiting` | condition met | `fired` / `pending` | disarm; record the outcome (§5); plan a wake on the owner (held during recovery) |
| FU3 | `fired` / `pending` | a wake claims it | `fired` / `claimed` | — |
| FU4 | `fired` / `claimed` | the wake is accepted (steer acknowledged or run started) | `done` / `delivered` | — |
| FU5 | `fired` | held wake dismissed, or the owner is archived or gone | `done` / `disposed` | — |
| FU6 | `waiting`, or `fired` while its wake is planned or held | cancel (agent or Morgan) | `cancelled` | disarm; leave the wake (an empty wake is superseded) |

The pure reducer is `packages/core/src/lifecycle/follow-up.ts` with table tests. **I-F1**: FU2 is a
compare-and-set on `rev` from `waiting`, so a follow-up fires at most once whatever triggers race.

### 4.1 Conditions

- **`finished`**: the watched thread's run that was live when the follow-up was made (or the next one, if it
  was idle) has ended, and nothing more will start on its own: no live turn, no pending or dispatching queue
  entry, no active sub-agent and no planned or dispatched wake. A thread archived or handed off counts as
  finished. Checked whenever one of the watched thread's turns reaches a terminal status.
- **`checksPassed`**: §4.3.
- **`afterDelay`**: `dueAt = created + delayMinutes` (1..1440). A clock-port timer fires it; a timer that
  runs early re-arms for the rest. While one waits, the engine doesn't idle-exit (lifecycle.md §10.1).

### 4.2 Delivery

A fired follow-up becomes `pending` and asks for a wake on its owner. The wake planner (subagents.md §4.1)
claims pending child results **and** pending follow-ups into one wake, so the one-open-wake rule covers both,
and routes it the same way: steer into a running turn when that's safe, otherwise a new run with
`origin: "childWake"` once the owner is idle; held when the owner is on hold or the engine just restarted.

### 4.3 `checksPassed`

Fires once when both hold:

1. The watched thread is **finished** as for `finished` (no live turn, no queued work, no active
   sub-agent or open wake), and one of its runs ended at or after the follow-up was made: the run live
   then, or a later one. (The row keeps `after_turn_seq` for `finished` only, so this condition counts
   runs by `ended_at` against the follow-up's `created_at`.)
2. Its **checks settled after that run and all passed**: every approved candidate check of the project
   has, as its latest result on the thread (`passed`/`failed`/`errored`/`timedOut`; a cancelled run
   isn't a result), `passed`, for the tree the checks ran on and the check's current version.

The checks feature reports a settled set through `FeatureHost.checksSettled(threadId, passed)` →
`DelegationPort.checksSettled` → `FollowUpService.checksSettled` on the lane: when a batch of check
runs ends without giving way to a turn or an engine stop (post-run checks or `checks.run`), and when a
run ends and every check already has a result for its tree (nothing to queue). A settled set that
failed leaves the follow-up **waiting**; the watched thread shows its failed checks on the Desk, the
launcher shows the follow-up it waits on (§7), and a later pass (another run, or Morgan's `checks.run`)
fires it. A thread archived or handed off won't run or check again, so that fires it, as for `finished`.

**No checks:** a project that can't run checks (untrusted, not Git, or no approved candidate check)
falls back to `finished`. At creation, an explicit `checks_passed` or a project default of
`checksPassed` is stored as `finished` and the tool result says so (`notes` on a launch, the start of
`next` on `mythra_followup_create`). A `checksPassed` follow-up whose project loses its checks later
is evaluated as `finished` when a watched run ends. A settle that a crash cut off before the lane heard
it isn't recovered: the follow-up waits for the next settled set.

### 4.4 Engine restart

Follow-ups are rows, so they survive restarts. Recovery (inside the delegation recovery pass) fires, late,
every waiting `afterDelay` follow-up whose `dueAt` has passed and every waiting `finished` follow-up whose
condition holds; their wakes are held (`child.deliverHeld` / `child.dismissHeld`). Afterwards the timers of
the rest are armed; one that comes due while the new engine runs fires normally.

## 5. Outcome and wake text

The outcome is the watched thread at fire time: its state and activity, its last run's status, and a
summary taken from that run's `mythra_report` (preferred), else its last assistant message if it completed,
else the failure; at most 16 KB, `truncated` when cut.

Fired follow-ups are delivered in one block, oldest first, inline while they fit in 16,000 bytes (the rest
point at `mythra_thread_read`):

```text
<mythra_follow_ups>
Follow-up fup_… [finished] on thread thr_… ("Fix the flaky upload test", claude · sonnet):
Your note: Merge it if the checks pass.
Thread status: idle; its last run completed.
Result (report):
…
</mythra_follow_ups>
Review each now and act: read more with mythra_thread_read, message the thread with mythra_thread_send,
or set another follow-up with mythra_followup_create.
```

## 6. Policy

Per project, the resolved `followUps.*` that Settings shows (M3.18): the user's own choice, else
`.mythra/project.json`, which can only make a limit stricter (decisions/0018):
`agentsMayLaunch` (default true), `defaultWhen` (`finished`), `delayMinutes` (30, the default delay),
`maxPending` (10 open follow-ups per owner thread). An unreadable config disables launches until it reads
again. Also enforced: a run launches at most 12 threads, or the project's `maxLaunchesPerRun` when that is lower
(counted separately from children), as nothing queues them; and a launch chain is at most 3 hops from a thread Morgan started.

## 7. On the Desk

Derived with the owner thread's other entries (`core/src/engine/desk-follow-ups.ts`, lifecycle.md §11):

- **Held results** (a wake held after a restart or while the owner is on hold, with child results,
  fired follow-ups or both): one bucket-1 `childResultsHeld` entry on the owner, e.g. "1 follow-up is
  held for you. Deliver or dismiss." (`child.deliverHeld` / `child.dismissHeld`). Like every bucket-1
  entry it keeps the thread out of "running".
- **Waiting follow-ups** the thread owns: `DeskEntry.waitingOn` (`{followUpId, threadId, title, when,
  dueAt?}[]`) on the thread's first entry (lowest bucket, never a `finished` one), so the thread stays in one place. A thread
  with no other entry (an idle launcher) gets a bucket-4 `followUpWaiting` entry that carries them:
  "Waiting on “Fix the flaky upload test” — when its checks pass", or "Waiting on 2 follow-ups".

Follow-ups and wakes are written on the global lane, outside the owner's steps. A lane transaction that
writes one names its owner (`delegation/desk-refresh.ts`); the commit reads the owner's follow-up Desk
state first and then runs a step on the owner that publishes the difference, so the `desk` topic's
deltas match its snapshot.

The Inbox lists only what needs the user, finished or works (product.md §2.8), so it leaves waiting follow-ups
out.

## 8. Not yet built

- **UI** (the other half of M3.19): drawing the Desk entries above (and a Cancel on waiting follow-ups),
  follow-up history (fired, done, cancelled), the launch card in the launcher's history, and the
  launched-by link on the thread. The engine publishes the entities, the Desk entries and `followUp.list`.
- Launch approval for paid targets (today: `refused`).
