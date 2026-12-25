# Lifecycle spec (M0.5)

Source of truth: [`docs/rebuild/PLAN.md`](../rebuild/PLAN.md). Wire shapes: [`protocol.md`](protocol.md).
Product meaning: [`product.md`](product.md).

## 1. Conventions

- Turns, delivery, queue entries, requests, leases, child tasks, follow-ups, criteria and second opinions are
  each **one pure reducer** in `packages/core/src/lifecycle`: `reduce(state, event) → {state, effects[]}`.
  Table tests in this file's format are the reducer's tests.
- The other machines live with the code that runs them: budgets (§4.4) in `packages/usage/src/limits.ts`, Run
  sessions and terminals (§7) in `packages/exec/src`, wakes (§8) in `packages/core/src/delegation/wakes.ts`,
  check runs (§9.1) in `packages/exec/src/checks` and the engine's `features/checks.ts`, the engine process
  (§10.1) in `apps/engine/src/lifecycle.ts` and `bootstrap/`, and the shell's (§10.2) in `apps/desktop`.
- **Events** are: commands (after validation), normalized provider events, process events (spawn, exit),
  Git/check results, and **named timers** listed in the tables. Nothing else. The UI never infers state from
  time; the engine's timers are explicit events with fixed durations.
- **Effects** run **after commit**. An effect that does I/O first persists its intent (part of the same
  transaction as the transition that emits it). Write effects are never retried blindly; only reads are.
- Columns: **From · Event · Guard · To · Effects**. `*` = any non-terminal state. Terminal states are
  absorbing unless a row says otherwise.
- **Runtime generation** = a counter bumped each time a provider session process is (re)started for a thread.
  Events carry `(generation, sessionId, providerTurnId)`; an event whose generation is not current is
  recorded as a diagnostic and otherwise dropped.

Timers (defaults; settings may not lower them below these):

| Timer | Duration | Used by |
| --- | --- | --- |
| `T_startAck` | 120 s | Turn `starting` waiting for the provider's start reply |
| `T_stopGrace` | 10 s | Turn `stopping` before forcing |
| `T_runStopGrace` | 5 s | Run session `stopping` before killing the job |
| `T_checkTimeout` | per check, default 600 s | Check run |
| `T_review` | 30 min | Second opinion (§9.6), from its start to its answer |
| `T_treeDebounce` | 300 ms | Tree hash recomputation after file events |
| `T_treeMaxWait` | 2 s | The same, when file events never pause |
| `T_idle` | 10 min | Engine idle exit |
| `IDLE_CLOSE_MS` | 65 min | Closing an idle provider process (§2.3) |
| `T_quarantinePoll` | 5 s | Checkout quarantine re-check |
| `T_ticket` | 60 s | Client ticket validity |

---

## 2. Turn (a "run" in product terms)

States: `queued → starting → running → stopping → {completed, failed, interrupted, cancelled}`, plus
`unresolved` (delivery unknown, parked) → `abandoned`.

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| T1 | — | `turn.send` / `attempt.requestChanges` / queue dispatch (Q3) / handoff / retry | thread `open`, no active turn, no hold, empty queue (or this is Q4), paid gate open for `apiKey` billing | `queued` | `thread.activeTurnId = id`; `delivery = notSent`; enqueue resource acquisition |
| T2 | `queued` | resources ready | lease acquired (L1/L2), provider session ready, dispatch gate open (§4.3) | `starting` | **persist** start intent + new `startSnapshot`; open/resume provider session if needed; begin billing check |
| T3 | `queued` | resources not ready | — | `queued` | set `waitingFor` (`lease`/`provider`/`dispatchGate`, or `agentSlot` for a sub-agent's run: subagents.md §6) |
| T4 | `queued` | `turn.stop` / thread archived | — | `cancelled` | release lease; `delivery` stays `notSent`; clear the `engineRestart` hold, which was about this turn |
| T5 | `starting` | billing/auth check fails (e.g. `BILLING_AMBIGUOUS`) | `delivery = notSent` | `failed` (`billingRefused`/`auth`) | release lease; no user content was sent |
| T6 | `starting` | `send.writeBegin` (internal, persisted **before** writing bytes) | — | `starting` | `delivery = inFlight`; arm `T_startAck` |
| T7 | `starting` | `turn.stop` | `delivery = notSent` | `cancelled` | release lease; never sent |
| T8 | `starting` | `turn.stop` | `delivery = inFlight` | `starting` | `stopRequested = true` (**latched**) |
| T9 | `starting` | provider start ack / `turn.started` | `!stopRequested` | `running` | `delivery = accepted`; record `providerTurnId` |
| T9b | `running` / `stopping` | provider start ack / `turn.started`, after other activity already showed the turn runs | no `providerTurnId` yet | unchanged | record `providerTurnId`; in `stopping`, send the interrupt again, which now names the turn |
| T10 | `starting` | provider start ack / `turn.started` | `stopRequested` | `stopping` | `delivery = accepted`; send interrupt; arm `T_stopGrace` |
| T11 | `starting` | provider `turn.ended(status)` **before** start ack | — | `completed`/`failed`/`interrupted` per status | `delivery = accepted` (completion proves receipt); terminal effects (§2.1) |
| T12 | `starting` | start RPC returns a definite error | `delivery = inFlight` | `failed` (`protocol`/`usageLimit`/…) | `delivery = notSent` only if the provider error proves non-acceptance (per quirk registry); else `unknown` → go T13 instead |
| T13 | `starting` | `T_startAck` fires, or transport breaks | `delivery = inFlight` | `unresolved` | `delivery = unknown`; thread hold `deliveryUnknown`; Desk entry |
| T14 | `running` | `turn.stop` | — | `stopping` | send interrupt; arm `T_stopGrace`; cascade stop to descendants (C8) |
| T15 | `running` | `turn.ended(completed)` | — | `completed` | terminal effects |
| T16 | `running` | `turn.ended(failed, kind)` | — | `failed` | terminal effects; `error.kind` from provider classification |
| T17 | `running` | `turn.ended(interrupted)` | — | `interrupted` (`providerError`) | terminal effects |
| T18 | `running` | provider process exited | — | `failed` (`crash`, `processExited`) | terminal effects; generation++ on next start |
| T19 | `stopping` | `turn.ended(interrupted)` | — | `interrupted` (`userStop`/`parentStop`) | terminal effects |
| T20 | `stopping` | `turn.ended(completed)` | — | `completed` | terminal effects (finished before the interrupt landed) |
| T21 | `stopping` | `T_stopGrace` fires | — | `interrupted` (`forcedStop`) | close session: kill provider job (whole tree); generation++; terminal effects |
| T22 | `stopping` | `turn.stop` again | — | `stopping` | no-op |
| T23, T24 | — | not used: a turn is never settled from the provider's own history (see below) | — | — | — |
| T25 | `unresolved` | `turn.resolve(retry)` | — | `abandoned` | create new turn (`origin = retry`, `retryOf`) via T1; clear hold; close the session (kill provider job, generation++): it may still start the old message |
| T26 | `unresolved` | `turn.resolve(markDelivered)` | — | `interrupted` (`resolvedByUser`) | `delivery = accepted`; clear hold; close the session as in T25; build receipt |
| T27 | `unresolved` | `turn.resolve(discard)` | — | `abandoned` | clear hold; close the session as in T25 |
| T28 | `*` except `unresolved` | engine recovery (§10.4) | per §10.4 | per §10.4 | — |
| T29 | `unresolved` | the live session's own start ack or activity (the provider was only slow) | current generation | `running`, or `stopping` if `stopRequested` | `delivery = accepted`; clear hold; when stopping, send interrupt and arm `T_stopGrace` |
| T30 | `unresolved` | the live session's own `turn.ended(status)` | current generation | `completed`/`failed`/`interrupted` per status | `delivery = accepted`; clear hold; terminal effects |
| T31 | `unresolved` | start RPC returns an error that proves non-acceptance | current generation | `failed` | `delivery = notSent`; clear hold; terminal effects |

**No T23 or T24.** They would have settled an `unresolved` turn from the provider's own history. PLAN.md section 2
uses that history only for resume, and a turn missing from it proves nothing about what's still on its way. So
only the live session (T29–T31) or the user (T25–T27) settles one.

### 2.1 Terminal effects (in order, same transaction unless I/O)

1. Settle every open item of the turn: running tools → `cancelled`, streaming text → `streaming = false`.
2. Expire every open request of the turn (R5).
3. Capture `endSnapshot` (Git checkouts). When this or the start snapshot fails, the turn goes on and the thread gets one `snapshotFailed` notice.
4. If the thread is a child: advance its child task (C6/C7).
5. Leave the writer group (L3); the lease frees when no member of the group is active.
6. Build a `Receipt` for `completed`/`interrupted`/`failed` when the checkout is Git and the turn was accepted.
7. Trigger post-run checks (K1): each check whose latest result isn't for this tree and its current
   version. The Receipt lists those that already have one beside the new runs.
8. `thread.activeTurnId = null`; dispatch the next queue entry (Q3).

### 2.2 Invariants

- **I-T1** At most one turn per thread is in `{queued, starting, running, stopping, unresolved}`.
- **I-T2** A turn whose `delivery ≠ notSent` is never sent again. A retry is a new turn with a new id, created
  only by `turn.resolve(retry)`.
- **I-T3** `starting` is entered only with the writer lease held and the start intent persisted.
- **I-T4** Stop is never lost: in `starting` it is latched and applied on start ack (T10), or the turn
  completes first (T11/T20).
- **I-T5** Every terminal transition runs §2.1 fully; no open tool, request or streaming item survives it.
- **I-T6** Stop of one turn never interrupts another turn (interrupt is addressed by `providerTurnId`).
- **I-T7** Completion before the start reply is valid and terminal (T11); a late start reply is ignored.
- **I-T8** The UI shows `status` and `delivery` exactly as persisted.

### 2.3 Closing an idle provider process

A thread's provider process stays open between turns. After `IDLE_CLOSE_MS` with nothing to do the engine ends
it, and the next message resumes the session in a new one (T2). 65 minutes is longer than any provider keeps a
prompt cache (about an hour), so a close never gives up a cache that still counts.

- The time runs from the end of the last turn, and again from anything the provider does by itself.
- Nothing closes while the thread has an active turn (`queued` and `unresolved` too), an open or claimed
  request, or a sub-agent at work, or while the adapter says the agent left something running that ends with
  the process (`ProviderSession.backgroundWork`; one that can't tell says so). The engine then waits the whole
  time again.
- The close is a step of the thread: it records `providerSession.idleClosedAt`, and the process ends after the
  commit. `updatedAt` stays as it was. The first turn on the resumed session clears it.
- The next session opens only once that process has ended, so two never write one transcript.
- A resumed session gets what the last one had: model, effort, permission mode, instructions and tools, in the
  same order, unless the user changed them. Only the `/mcp` credential is new. A session that started from a
  briefing (M3.38) gets that briefing again.
- What the user allowed "for this session" lasts as long as the session, not the process. The adapter says what
  that is (`ProviderSession.sessionGrants`), and the engine saves it in the step that records the answer as
  delivered, as `providerSession.allowed` with the permission mode it was given in. Every resume of that session in
  that mode gets it back (`OpenOptions.sessionGrants`): after an idle close, an engine restart, a crash of the
  provider, or a changed model or effort. The adapter restores exactly that and nothing wider; what it can't
  restore is asked again (CLAUDE-093, CODEX-083, CURSOR-032).
- It ends when the thread is archived, when a turn starts in another permission mode or on another provider or
  account, when the agent's session is a new one (`/clear`), and when the session can't be resumed.

---

## 3. Delivery

Delivery is a field of the turn with its own monotonic machine.

| From | Event | To |
| --- | --- | --- |
| `notSent` | `send.writeBegin` (persisted before bytes) | `inFlight` |
| `notSent` | turn cancelled / billing refused | `notSent` (final) |
| `inFlight` | start ack, `turn.started`, any event for this `providerTurnId`, or completion | `accepted` |
| `inFlight` | provider error proving non-acceptance (quirk-registered only) | `notSent` |
| `inFlight` | `T_startAck`, transport break, or engine death | `unknown` |
| `unknown` | the live session starts, works on or ends the turn (T29, T30) | `accepted` |
| `unknown` | the live session's late error proving non-acceptance (T31) | `notSent` |
| `unknown` | `turn.resolve(markDelivered)` | `accepted` |

Invariants:
- **I-D1** Monotonic: `notSent → inFlight → {accepted | unknown}`, `unknown → {accepted | notSent}`. Never
  `accepted → *`.
- **I-D2** `unknown` always freezes dependent work: the thread gets hold `deliveryUnknown`; its queue does not
  dispatch until the turn is resolved.
- **I-D3** "Never sent / accepted / delivery unknown" are the only user-visible values; `inFlight` is shown as
  "sending" and never survives an engine restart (it becomes `unknown`).
- **I-D4** Only the live session's own events, of the same runtime generation (T29–T31), or the user
  (T25–T27) settle an `unknown` delivery — never timing or silence.

---

## 4. Queue entries and dispatch

### 4.1 Binding

Captured at enqueue: `provider, model, effort, permissionMode, accessLevel, authFingerprint, billing,
checkoutId, checkoutIdentity, isolated`, plus `requires = {afterTurnId, status: completed}`.

### 4.2 Machine

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| Q1 | — | `turn.send`, `attempt.requestChanges` | thread has active turn, hold, or non-empty queue | `pending` | capture binding; append at end |
| Q1b | — | `turn.send`, `attempt.requestChanges` | otherwise idle, but billing = `apiKey` and a budget is `reached` | `held` (`spendingLimit`) | capture binding; Desk entry `spendingLimit` |
| Q2 | `pending`/`held` | `queue.edit` / `queue.move` | expected rev | same | update input / position |
| Q3 | `pending` | head of queue **and** thread has no active turn **and** no thread hold | — | `dispatching` | revalidate (Q4–Q7) in the same transaction |
| Q4 | `dispatching` | revalidation passes | binding == current context, `afterTurnId` turn is `completed`, spend gate open or `allowOnce` | `dispatched` | create turn via T1 (`origin = queue`) |
| Q5 | `dispatching` | context differs | — | `held` (`contextChanged`, with `diff`) | Desk entry `queueHeld` |
| Q6 | `dispatching` | prior turn not `completed` | — | `held` (`priorTurnNotCompleted`) | Desk entry |
| Q7 | `dispatching` | billing = `apiKey` and a budget is `reached` | `!allowOnce` | `held` (`spendingLimit`) | Desk entry `spendingLimit` |
| Q8 | `held` | `queue.release(rebind)` | expected rev | `pending` | binding := thread's current binding; `requires.afterTurnId` := the thread's active turn, or none (releasing accepts how the ended turns came out; otherwise Q6 re-holds it after an interrupted or failed turn forever) |
| Q9 | `held` (`spendingLimit`) | `limits.allowOnce` | expected rev | `pending` | `allowOnce = true` (consumed at Q4) |
| Q10 | `pending`/`held` | `queue.remove` | expected rev | `removed` | — |
| Q11 | `pending` | engine recovery after a crash | thread had a turn in `starting`/`running` | `held` (`engineRestart`) | — |
| Q12 | `pending` | engine start after a **clean drain** | — | `pending` | dispatch resumes normally (revalidated at Q4) |
| Q13 | `pending` | `queue.steer` ("Send now") | expected rev; the thread's active turn is `running` on a provider with `capabilities.steer`; the entry's binding equals that turn's (I-Q1) | `dispatching` with `steer = {turnId}` | after commit: steer it into that turn, once (a write RPC, never retried); nothing else can edit, remove or dispatch it meanwhile |
| Q14 | `dispatching` (steer) | the provider took the steer | — | `dispatched` (`dispatchedTurnId` = that turn) | the user item (and its image items) joins that turn |
| Q15 | `dispatching` (steer) | the provider provably didn't take it (refused, or nothing was written: the turn changed, an attachment is gone) | — | `pending` | an `info` notice; the queue gets a chance to dispatch (Q3) |
| Q16 | `dispatching` (steer) | written, never confirmed or refused | — | `held` (`deliveryUnknown`) | Desk entry `queueHeld`; only Q8 (release) or Q10 sends or drops it (I-D2) |
| Q17 | `pending` | `queue.steer` on an idle thread | expected rev; no active turn, no thread hold | `dispatching` | `requires.afterTurnId` := none (the user's choice accepts how earlier turns ended, as Q8 does); then Q4–Q7 in the same transaction, past the head of the queue |

Thread-level **dispatch hold** (`thread.hold`) blocks Q3 for the whole thread: `deliveryUnknown` (cleared by
T25–T27, T29–T31), `engineRestart` (cleared by `thread.releaseHold`, which sends the turn it holds, or by T4, which
drops it), `checkoutQuarantined` (cleared by L7/L8), `providerUnavailable` (cleared when the provider is
`ready` again).

### 4.3 Dispatch gate (engine-wide, auto-resuming)

The gate is closed while the engine is `draining`, the disk is full, or the provider is not `ready`. A closed
gate keeps turns in `queued` with `waitingFor = dispatchGate`; it never holds or discards anything.

### 4.4 Spending budgets

| From | Event | To | Effects |
| --- | --- | --- | --- |
| `off` | `limits.set(limitUsd ≠ null)` | `ok`/`warning`/`reached` by current spend | — |
| `ok` | spend ≥ 80% | `warning` | one notice per budget per period |
| `ok`/`warning` | spend ≥ 100% | `reached` | close the paid gate: Q7 holds, child launches need approval with `SPENDING_LIMIT_REACHED` shown |
| `warning`/`reached` | period rolls over / limit raised | `ok` (or `warning`) | already-held entries stay held until released (Q8/Q9) |
| any | `limits.set(null)` | `off` | — |

Spend counts only `billing = apiKey` usage. Running turns are never stopped by a budget.

### 4.5 Invariants

- **I-Q1** A queue entry dispatches only with the context it was queued in, or after the user explicitly
  rebinds it.
- **I-Q2** A queue entry dispatches only after the turn it follows `completed`.
- **I-Q3** Held entries never auto-release. Gate waits (§4.3) always auto-resume.
- **I-Q4** Dispatch is FIFO by `position`, except an entry the user sends now (Q13, Q17); at most one entry
  per thread is `dispatching` when a transaction commits. An entry whose steer is out (Q13) at the head of
  the queue holds dispatch (Q3) until Q14–Q16 says how it went.

---

## 5. Requests (approvals, questions, child launches, Run control)

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| R1 | — | provider `request.approval`/`request.question`, child launch (C2), agent Run control | turn `running`/`stopping` | `open` | flush text first; Desk entry; notification |
| R2 | — | provider request of an **unknown kind** | — | `expired` (`unsupportedDenied`) | answer the provider with deny (fail closed); visible item |
| R3 | `open` | `request.answer` | `expectRev` matches **and** `state = open` **and** `runtimeGeneration` current **and** the answer is one the request offers (its kind, options and questions; else `INVALID_PARAMS`) (single compare-and-set in the command's transaction) | `claimed` | store `claim{by, at, answer}`; then respond RPC to provider |
| R4 | `open`/`claimed`/`answered` | another `request.answer` | — | unchanged | error `REQUEST_ALREADY_CLAIMED` with the winning claim (or `REQUEST_EXPIRED`) |
| R5 | `open` | owning turn terminal, provider withdrew/resolved it, or runtime generation changed | — | `expired` | Desk entry removed |
| R6 | `claimed` | provider respond RPC succeeds | — | `answered` | — |
| R7 | `claimed` | respond RPC fails or the session is gone | — | `undelivered` | **not retried**; turn proceeds to its own outcome; visible notice |
| R8 | `claimed` | owning turn terminal before respond completes | — | `undelivered` | — |
| R9 | — | as R1, on a **child** thread (a delegated sub-agent) | turn `running`/`stopping` | `open`, `routedTo = parentAgent` | flush text first; route to the parent agent (subagents.md §4.5); **no** Desk entry, **no** notification |
| R10 | `open` (routed) | `request.answer` by `agent:<parentThreadId>` | R3's guards **and** the principal's thread is `routedTo.parentThreadId` (else `NOT_FOUND`) **and** the call comes from the parent's running turn **and** the answer is within the parent's ceiling (subagents.md §5.2; else `FORBIDDEN`) | `claimed` | as R3; notice in the child's transcript naming the parent agent |
| R11 | `open` (routed) | no parent agent can answer: the run it went to ended without answering, the parent's run failed or was stopped, the parent is archived or held, the deadline passed, or its wake would be held | — | `claimed` by `engine` with the provider's deny option (the reason as feedback; a question gets "No answer: *reason*") | then R6/R7; notice in the child's transcript with the reason. No deny option: the child's turn is stopped (R5) |

`childLaunch` and `runControl` requests are answered by the engine itself (no provider RPC): R6 happens in the
same transaction as R3 and triggers C3/C4, or wakes the tool call that asked (S3).

Invariants:
- **I-R1** A request is claimed at most once; the claim and the command receipt commit together.
- **I-R2** A claimed answer never changes.
- **I-R3** Requests from an older runtime generation can never be answered (they are `expired`).
- **I-R4** Unknown permission requests fail closed and are shown, never silently approved.
- **I-R5** Mythra never fakes a permission mode by auto-answering approvals (except the denies of R2
  and R11).
- **I-R6** A request routed to a parent agent (R9) never reaches the user: no Desk entry, notification,
  tray count, `waitingOnYou` activity or approval card. It's delivered to the parent at most once, and
  never re-delivered after a restart (it expired, §10.4).
- **I-R7** Only the parent thread's own running turn can answer a routed request, and never above its own
  access.

---

## 6. Checkout leases

A checkout is identified by `identity` = resolved real path (junctions and symlinks followed, case-folded on
Windows) + volume serial/file id of the root. Two `Checkout` rows with the same identity share one lease.

Holders:
- **Writer (exclusive):** a **turn group** = the turns of one thread plus the turns of its children with
  `isolation = shared`; a **check run**; a **Git op** (`keep`, `handoff`, `remove`, `land`, `undo`, `tick`, `commit`).
- **Shared (non-exclusive, never block turns or checks):** Run sessions and terminals. The `remove` Git
  op is refused (`LEASE_BUSY`) while any shared holder is live, and `undo` while a Run session is (a
  running app may be reading or writing the files undo puts back).
- **`land`** (protocol.md §6 "Land") holds the attempt's checkout from `land.start` to its end, and
  also the checkout of the folder where the target branch is checked out while it moves that branch
  (refused while a turn or another writer works there: nothing moves). Land's own checks run inside
  its hold. It holds the folder's checkout too while it commits the user's own changes there, and from
  setting them aside until they're back; `land.putBack` takes it as `land`. Its cleanup removes the worktree only while it holds the lease, so no turn, sub-agent or
  check can start there meanwhile, and never while a Run session or terminal is open in it.
- **`tick`** (protocol.md §6 "Plans") holds the checkout of the folder the branch is checked out in
  while a plan item's tick is committed there. Land's own tick runs inside Land's hold.
- **Set up Git** and **Commit them first** (`commit`) come from no thread: they take the project folder's lease
  by its real path on the global lane, whether a thread uses the folder or not.
- A folder no thread uses has no checkout row and so no lease. Branch moves (Land's and a tick's) also
  run one at a time per repository (GIT-008), which covers that folder too.

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| L1 | `free` | writer acquire (turn T2, check K2, git op) | — | `held(writer)` | persisted in the acquiring transaction |
| L2 | `held(turnGroup g)` | member of `g` acquires (next turn, shared child) | — | `held(g)` | the turn joins the stored members |
| L3 | `held(turnGroup g)` | member terminal (the thread's own turn or a shared child's, in any order) | members > 1 | `held(g)` | the turn leaves the stored members |
| L4 | `held(writer)` | last member/holder done | the id that took it (a Git op's own, stored with the lease) | `free` | wake waiting turns (T3); a release by anyone else, also by another op of the same kind, changes nothing |
| L5 | `held(checkRun)` | a turn (of any thread) wants to dispatch | — | `held(checkRun)`, then `held(turnGroup)` after the check releases (L4) | cancel check (`superseded`, K8); the turn waits and the check's release wakes it |
| L6 | `held(x)` | different writer acquires | — | unchanged | requester waits (`waitingFor = lease`) or gets `LEASE_BUSY` (git ops, Keep) |
| L7 | — | engine recovery finds a recorded writer process alive (pid + start time + exe path verified) | — | `quarantined` | thread hold `checkoutQuarantined`; Desk entry; arm `T_quarantinePoll` |
| L8 | `quarantined` | `T_quarantinePoll`: verified process gone, or `resolveQuarantine(recheck)` confirms gone | — | `free` | clear holds |
| L9 | `quarantined` | `resolveQuarantine(terminate)` | process still verified | `free` | kill that verified process tree (never by name or unverified PID) |
| L10 | `held(handoff same)` | `handoff.start(checkout = same)` | source group idle | `held(turnGroup target)` | atomic transfer in one transaction |

Invariants:
- **I-L1** At most one writer holder per checkout identity at any time.
- **I-L2** One active turn per thread (I-T1) and one writer group per checkout together mean two threads can
  never write the same folder at once, through any path alias.
- **I-L3** The lease is held before any provider I/O for a turn and before any check or Git write.
- **I-L4** After engine death, a checkout whose writer may still be alive is quarantined until ownership is
  established; it is never assumed free.
- **I-L5** Leases are persisted; on a clean start every non-quarantined lease is `free`.
- **I-L6** A turn group holds the checkout until its last member's turn is terminal, whichever thread
  it belongs to. A parent whose own turn ended still holds it while a shared sub-agent works there, so
  Keep, checks, Undo and Land wait (`THREAD_BUSY` for the parent's own commands) and so do other
  threads (`LEASE_BUSY`, or their turns wait). The member turn ids are stored with the lease (M3.31),
  never rebuilt from the turn that ends, so a restart reads them until §10.4 frees the lease.

---

## 7. Run sessions (and terminals)

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| S1 | — | `runSession.start` (user) | project trusted, the command saved (default: the first), no active session on this checkout | `preparing` or `running` (no `beforeEachRun`) | spawn via `mythra-spawn` (Job Object) in checkout; take shared lease |
| S2 | — | agent tool `mythra_run_start` | as S1, plus `accessLevel = full`, a thread grant, or an approved `runControl` request | as S1 | `startedBy` = the agent's turn |
| S3 | — | the agent needs approval | — | no session yet | `runControl` request (R1); the call waits up to 45 s, then answers `waiting` and the agent calls again with the request's id |
| S4 | `preparing` | setup exits 0 | — | `running` | spawn `run` |
| S5 | `preparing` | setup exits ≠ 0 or fails to spawn | — | `failed` (`setup`) | `run` never starts |
| S6 | `preparing`/`running` | `runSession.stop` (user, or approved agent stop) | — | `stopping`, `stopped = true` | send CTRL_BREAK/SIGINT to the group; arm `T_runStopGrace` |
| S7 | `stopping` | process exits | — | `exited` | release shared lease |
| S8 | `stopping` | `T_runStopGrace` | — | `exited` (`exitCode` = kill) | close Job Object (kills tree) |
| S9 | `running` | process exits by itself | — | `exited` | — |
| S10 | `running` | spawn error | — | `failed` (`spawn`) | — |
| S11 | `*` | engine stops (drain-stop, crash) | — | `lost` (recorded at next start) | Job Object already killed the tree |
| S12 | `running`/`preparing` | `runSession.restart` | — | `stopping` → new session `preparing` | new `RunSession` id and output; the same command, or `commandId` in its place |

Invariants:
- **I-S1** At most one non-terminal Run session per checkout identity.
- **I-S2** Run commands execute only in trusted projects, with `cwd` inside the checkout.
- **I-S3** Finding a run command (`runConfig.find`) never spawns the run or setup command and never installs
  anything; it is a read-only provider turn.
- **I-S4** An agent starts, stops or changes the saved commands only with approval, unless its turn has full
  access. "Allow for this thread" covers starting and stopping, never saving. One approval is good for one act, in
  the turn that asked, and does what the user saw, whatever the agent's next call says. A Run this thread's own
  agent started it may stop without asking. A sub-agent below full access is refused and tells its parent.
- **I-S6** The commands live in the engine's database, never in the repository (decisions/0018). Saving runs nothing.
- **I-S7** A session with `stopped` ended because someone stopped it: its exit code is never shown as a failure.
- **I-S5** Run sessions survive window close; the engine does not idle-exit while one is running.

**Terminal sessions:** `opening → open → exited(code) | closed`. `terminal.close` → `closed` (kill pty tree).
Engine stop → `closed`, an `exited` one too (at the next start). Shared lease only. A terminal keeps the engine
from idle exit while `open`. Input and a size that come while it's `opening` are kept for the shell.

**Archiving:** `thread.archive` is refused while the thread has an `opening` or `open` terminal (`terminalOpen`),
or a live Run session on its checkout that no other thread shows (`runLive`): an archived thread can't be
opened, so nobody could stop them.

---

## 8. Child tasks (managed sub-agents)

[`subagents.md`](subagents.md) §3.4–§5 is authoritative for the delegation reducer (`reduceChildTask`), wakes
and cascade; this section lists only the states and the guarantees other machines rely on. Wire values are
the camelCase forms in `protocol.md` §5.7.

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| C1 | — | parent tool `mythra_delegate` | parent turn `running`; depth, fan-out and launch limits; billing not ambiguous; no reached budget for a paid target | `awaitingLaunchApproval` (paid + the opt-in policy `confirm`) or `queued` | access := `resolveChildAccess(parent, requested)` (default `inherit`); else `launchDenied` with the reason |
| C2 | `awaitingLaunchApproval` | `childLaunch` request approved / denied, or parent Stop | — | `queued` / `launchDenied` | — |
| C3 | `queued` → `starting` → `running` | the child thread's first turn follows §2 (T1–T9) | shared: join parent's writer group (L2); worktree: new worktree from parent snapshot or HEAD | per §2 | — |
| C4 | `running` | child has an open request (R9) | — | `blocked` | route it to the parent agent (subagents.md §4.5); nothing for the user (I-R6) |
| C5 | `blocked` | request settled | — | `running` | — |
| C6 | `running` | child turn ends, own children still active | — | `waitingChildren` | — |
| C7 | `running`/`waitingChildren` | child turn terminal and subtree settled | — | `completed`/`failed`/`interrupted` | record result; `delivery = pending` unless acknowledged; plan a **wake** (subagents.md §4) |
| C8 | non-terminal | `mythra_task_cancel`, `child.cancel`, user Stop on the parent (cascade) or the child | ceiling check on every node (agent paths only) | `cancelled` after the child's turn is terminal | stop latched/interrupt per §2; pending launches → `launchDenied` |
| C9 | engine recovery | child turn ended by §10.4 / `queued` again | — | `interrupted` (`engineRestart`) / `queued` | the result joins the parent's held wake, never a run of its own / — |

Wakes are ordinary parent sends: they pass queue revalidation (§4), the paid gate (§4.4) and the delivery
machine (§3). One open wake per parent thread at a time.

Invariants:
- **I-C1** A child's access never exceeds its parent's at launch (`resolveChildAccess`); the ceiling holds for
  the whole subtree.
- **I-C2** User Stop on a parent cascades depth-first to every active descendant before the parent's turn
  reaches its terminal state; stop effects use the control lane.
- **I-C3** Every paid launch shows its cost source and scope: a notice card under `notify` (the default,
  decisions/0006), an approval first under the opt-in `confirm`. Ambiguous billing never launches, and a
  reached budget refuses it.
- **I-C4** A `shared` child writes only inside its parent's writer group (I-L1 holds).
- **I-C5** After an engine restart no wake starts a run by itself; held wakes wait for Deliver or Dismiss.
- **I-C6** Each child is a normal task/thread: every turn, request, lease, check and delivery rule applies.
- **I-C7** A terminal child task never reopens; a follow-up is a new task on the same child thread.

---

## 9. Check runs and staleness

### 9.1 Check run

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| K1 | — | turn terminal (§2.1 step 7) or `checks.run` | project trusted; definition `approved`; thread's writer group idle (no active turn, no running shared child) | `queued` | one run per approved candidate check |
| K2 | `queued` | writer lease acquired | — | `preparing` | `checkBefore` snapshot → `tree` |
| K3 | `preparing` | — | definition input hashes still match | `running` | spawn command (Job Object), arm `T_checkTimeout` |
| K4 | `preparing` | input hashes changed | — | `cancelled` | definition → `needsReapproval`; Desk notice |
| K5 | `running` | process exits | — | `verifying` | `checkAfter` snapshot → `treeAfter` |
| K6 | `verifying` | — | — | `passed` (exit 0) / `failed` (≠ 0) | `mutated = tree ≠ treeAfter`, `mutatedFiles`; release lease; update receipt |
| K7 | `running` | `T_checkTimeout` | — | `timedOut` | kill job; release lease |
| K8 | `queued`/`preparing`/`running` | `checks.cancel`, or a turn of the same thread dispatches (L5) | — | `cancelled` (`user`/`superseded`) | kill job; release lease |
| K9 | `preparing`/`running` | spawn failure, missing tool | — | `errored` | — |
| K10 | `*` | engine stop | — | `cancelled` (`engineStopped`) | — |
| K11 [M4.4] | — | a Receipt is written, or `checks.run` names reproduction checks | trusted Git project; check `approved` and made for this task | `queued` | for each check one run on the task's base and one on the Receipt's tree, unless there's one to use again (below). If that can't be worked out, the Receipt is still written, without them |
| K12 [M4.4] | `queued` | its turn: one at a time per project, after the turn's candidate checks | definition still `approved`, at the same version (else `cancelled`) | `preparing` | make a disposable tree of exactly `tree`, run the project's worktree setup command in it, then put the approved scripts in place |
| K13 [M4.4] | `preparing` | the tree or its setup fails | — | `errored` | never `failed`: the check didn't run, so it says nothing about the files |
| K14 [M4.4] | `preparing` | the tree is ready | — | `running`, then as K6, K7 or K9 without `verifying` | record the result, then delete the disposable tree |
| K15 [M4.4] | `queued`/`preparing`/`running` | `checks.cancel`, or a newer Receipt of the same thread (its runs for the older one, never a run on the base) | — | `cancelled` (`user`/`superseded`) | kill job; delete the disposable tree |

**Reproduction checks** (K11–K15) run a command that fails while the problem is there, on the files the
task started from and on what the attempt left. Both go through the same steps, so a difference in the
result comes from the attempt's changes.

- **Used again.** A live run, or a `passed` or `failed` one, for the same check version and tree: the base's
  by every attempt of the task, the attempt's by its own thread. A check named in `checks.run` runs again even
  with a result, but never twice at once.
- **The disposable tree** is a folder under `~/.mythra/code/trees`: a linked worktree of the repository, detached
  at the snapshot's commit and without a branch. Its files are written from the snapshot's tree and hashed
  again before anything runs. A record naming the repository is written before the folder and deleted after it,
  so whatever a crash leaves can be found.
- **No lease.** Both trees are pinned snapshots and nothing else works in the copies, so these runs hold no
  checkout, wait for no turn and give way to none (K8's second event and I-K3 are about candidate checks). Keep,
  Undo and Land don't wait for them either.
- **The scripts.** Such a check belongs to one task. Saving it approves its command and the scripts that runs,
  kept by digest (`pinnedFiles`): the files the command names, the `package.json` scripts it reaches and the
  files those name, a `Makefile` or `justfile`, and any declared `inputs`. They're the base's version (or the
  project folder's, or the attempt's, for one the base doesn't have) unless the user chose the attempt's.
  Every run checks the digests and puts these versions in place, so an attempt's edits to them never run. That
  leaves no input to watch: the check never becomes `needsReapproval`.
- **Edited tests.** What a script imports isn't followed. So a run on an attempt carries `needsReview` when the
  attempt changed a test or the test runner's configuration, or wrote a script for the check that nobody
  approved. A pass then proves nothing until the user has looked. An approved script is the exception, also when
  it's a test itself: its approved version ran, so an edit to it is only named (`replacedScripts` on the run,
  `reproScriptEdited` among the Receipt's risks) and the pass counts (decisions/0016).
- **Freshness** (§9.3). A run on the base is compared with its own tree, never with the attempt's live files.

### 9.2 Definition

`approved → needsReapproval` when its command/cwd changes (via `checks.save` it becomes a new approved
version instead) or a file listed in `inputs` changes hash in the project's base. `needsReapproval →
approved` by `checks.reapprove`. `approved ⇄ disabled` by `checks.setEnabled`.

### 9.3 Freshness [M4.2]

Freshness is a **pure function** of trees and versions, computed whenever a result is served and never stored:

```
freshness(result, attempt) =
  stale[treeChanged]              if attempt.liveTree ≠ result.tree
  stale[definitionChanged]        if (check runs, and verdicts from one) check.version ≠ result.checkVersion or check.state ≠ approved
  stale[criterionChanged]         if (evaluations) criterion.version ≠ evaluation.criterionVersion
  stale[baseChanged]              if (reproduction) base result tree ≠ task.base.tree
  unknown                         if attempt.liveTree isn't known, and nothing above already says stale
  current                         otherwise
```

Every reason that applies is listed. A Receipt depends on its tree alone.

**The live tree** is hashed from a temporary index (tracked + non-ignored untracked files), and hashing leaves
nothing behind in the repository (GIT-030). The engine watches a checkout while a client is subscribed to one
of its threads or their task, and for a minute after:

- `T_treeDebounce` after the last file event (`T_treeMaxWait` after the first, if they never pause) it hashes
  the checkout again and publishes what changed. Without any result on it, there's nothing to hash for.
- Events inside `.git`, and for paths Git ignores, don't count, so a build or a dev server doesn't cause a hash.
- While everything is stale already, only putting the files back can change an answer, so it hashes less often:
  it rests four times as long as the last hash took. While a turn runs too, only the turn's end can, so it
  waits for that. The end snapshot is the live tree; it isn't hashed twice.
- Asked for while an edit hasn't been hashed yet, a result that matched reads `unknown`, never `current`.
- Before Mythra removes a worktree it stops watching it. The files of a removed checkout are what its newest
  Receipt describes, so that Receipt and its verdicts stay as they were.
- `receipt.get`, `receipt.list`, `checkRun.get`, `criteria.history` and the commands that name a tree read the
  live tree first; they never answer from an old one.

### 9.4 Done criteria and verdicts [M4.1]

A criterion is `{version, removed}` on its task. A verdict (`CriterionEvaluation`) is written once, for one
attempt, criterion version and tree. protocol.md §5.4 has the wire rules.

| # | Event | Guard | Effects |
| --- | --- | --- | --- |
| V1 | `criteria.pin` | the project is a Git repository; for `command`, a check to link, or a trusted project and scope `host` to make one | version 1. A check that already has a result on an attempt gives its verdict now (V4) |
| V2 | `criteria.edit` | not removed; the text or the check differs (else nothing happens) | version + 1; the old text is kept; older verdicts read `criterionChanged`; V4 for the new version |
| V3 | `criteria.remove` | not removed | `removed`; the verdicts stay; a check made only for it is disabled (a reproduction check never is) |
| V4 | the newest result of the linked check on an attempt has no verdict for the current version | the run `passed` or `failed` on the attempt, at the check's current version; a pass that `needsReview` [M4.4] doesn't count | `passed` / `failed`, for the run's tree, at the run's end |
| V5 | `criteria.signOff` | `statement` or `manual`; the attempt is open; `tree` is the live tree | `signedOff` |
| V6 | `criteria.override` | `command`; the attempt is open; `tree` is the live tree; the verdict that counts is `failed` and current | `overridden`, with the reason |
| V7 | `criteria.revoke` | a sign-off or an override, not revoked yet | `revokedAt`; the verdict before it counts again |
| V8 | an attempt's newest Receipt has no claim for the current version | the agent's report names the criterion's text under `verified` | `claimed`, for the Receipt's tree |

V4 and V8 are comparisons, not events: they run after a check run ends, after a Receipt, after V1 and V2, and
at engine start, and write only what's missing. So a crash between a run's end and its verdict loses nothing.

**The verdict that counts** for a criterion on an attempt: leave out revoked ones; leave out claims unless
there's nothing else; take the current ones if there are any; take the latest. **Met** = that verdict is
`passed` or `signedOff`, and current.

Invariants (checks, freshness and verdicts):
- **I-K1** Every check result records tree, command, cwd, toolchain, exit code and bounded output.
- **I-K2** Only `approved` definitions run; a changed definition or input needs re-approval first.
- **I-K3** Candidate checks never run while an agent (or a shared child) can write the same checkout.
- **I-K4** [M4] A result is shown as current only while `freshness = current`; stale results stay in history.
- **I-K5** [M4] Overrides and sign-offs are bound to a tree and go stale by the same rule; an override never
  renders as a pass.
- **I-K6** Agent claims (`mythra_report`) never produce a check result or a criterion status other than
  `claimed`, and an agent can't pin, edit, remove, sign off, override or revoke.
- **I-K7** [M4] A verdict's version, tree, status and evidence never change once written, and it's never
  deleted: revoking adds `revokedAt`, and freshness is computed beside it.
- **I-K8** [M4.4] A disposable tree holds one run and is deleted when that run ends, however it ends. What a
  crash or a file still in use left behind is deleted before the next reproduction run, and when the engine
  starts.

### 9.5 Findings on an attempt's lines [M4.5]

A finding keeps two places: where it was written (its **anchor**: tree, file, line numbers and what the lines
said) and where those lines are now, which is what clients see. protocol.md §5.4a has the wire rules.

| # | Event | Guard | Effects |
| --- | --- | --- | --- |
| N1 | `findings.add`, or a finding in a second opinion's answer (§9.6) | the lines are in the diff of the Receipt it names | open, placed on that Receipt. A second opinion's is kept without the guard too, on no line |
| N2 | `findings.resolve` | open (else nothing happens) | `resolvedAt`; it rests where it is |
| N3 | `findings.reopen` | resolved (else nothing happens) | open |
| N4 | an open finding is placed on another Receipt than its attempt's newest | Git could read both trees | placed on the newest one, or `outdated` there |

N4 is a comparison, like V4: it runs after a Receipt, after N1 and N3 and at engine start. Git is asked outside
every lane. The answer is written on the global lane, only if that Receipt is still the newest and the
finding still open. When Git can't answer, the finding stays where it was and N4 tries again after the next of
these.

**Where the lines went** is a pure function of the anchor and one patch (`core/findings/lines.ts`). It always
starts from the anchor and never from the last place found, so nothing drifts, and lines a later run puts
back are found again.

For `new`, lines of the attempt's files, the patch is from the anchor's tree to the Receipt's, for that file and
through a rename Git recognises:

1. A line the patch keeps moves by what was added and removed above it. The finding goes from the first of
   its lines that's left to the last, and takes in what was put between them.
2. A line without a letter or a digit (a bracket, a blank one) isn't proof of anything by itself, because Git
   pairs it with any other like it. It counts beside a line that is left, and then the nearest one like it is
   meant. A finding on nothing but such lines follows them.
3. When none is left, the same block added elsewhere in the file is where they moved, whatever its
   indentation: only if it's there once and has at least 16 letters and digits.
4. Otherwise they're gone. So are those of a deleted file, of one that turned binary, and of one whose patch
   is too big to read whole.

For `old`, lines the attempt removed, it's the attempt's whole diff. Their numbers are the base's and never
move. The finding goes from the first to the last that is still removed; once they were all put back, they're
gone.

A block moved into another file isn't followed: the finding is outdated there, with what its lines said.

A finding on no line has nothing to follow: N4 only moves it on to the newest Receipt, and it's never outdated.

Invariants (findings):
- **I-N1** An open finding is always listed. One whose lines are gone is `outdated`, with their last text, and is
  never resolved, moved to a guess or left out because of it.
- **I-N2** The engine never resolves or reopens a finding, and an agent can't add, resolve or reopen one. A
  second opinion's come from the one answer the user asked for.
- **I-N3** A finding's anchor, text and severity never change once written.
- **I-N4** Request changes sends the text the user confirmed, once per press. The engine never writes or sends
  one by itself. From then on it's a message like any other: a delivery that isn't certain follows §3.

### 9.6 Second opinions [M4.7]

One review of one Receipt's changes by an agent of another provider. protocol.md §5.4b has the wire rules.

States: `running → {done, failed, cancelled}`.

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| O1 | — | `review.start` | **the user** sent it; the thread isn't a sub-agent's and isn't `discarded`; `receiptId` is its newest Receipt, which lists changed files and whose files are still kept; no review of this attempt is `running`; the reviewer is another provider than the Receipt's, `ready`, and has a mode that only reads; it bills what the user was shown; its plan isn't at its limit; no spending limit pauses the attempt's paid runs | `running` | after the commit: a throwaway copy of the Receipt's files; one read-only session in it and one message; arm `T_review` |
| O2 | `running` | the reviewer's turn completed, it wrote something, and its copy is as it was | — | `done` | close the session; what it wrote becomes findings (N1) |
| O3 | `running` | the copy, the session or the turn failed; it wrote nothing; a file in its copy changed; the session bills something else than O1 said (nothing is sent then); `T_review` | — | `failed`, with the reason | as O2, for what it had written by then |
| O4 | `running` | `review.cancel` | — | `cancelled` | close the session; what it wrote is dropped |
| O5 | `running` | the engine stops, or finds it `running` at its next start | — | `failed` ("The engine stopped during the review.") | as O3; after a crash there's nothing left to keep, but what it used is counted already |

The first event ends the run, and any later one changes nothing: a cancel and an answer that cross can't both
win. The copy is deleted however the run ends. One that a crash or a file still in use left behind goes before
the next review, or when the engine starts.

Invariants:
- **I-O1** Only the user starts a review. The engine never starts one by itself, never tries a failed one again
  and never sends its message twice; after a restart it's `failed`, not repeated.
- **I-O2** The reviewer can only read. It works in its own copy and never in the attempt's checkout, in its
  provider's read-only mode, without Mythra's agent tools and, with Claude and Codex, without the user's own
  MCP servers (CLAUDE-035, CODEX-071). Every request it makes is denied. If a file in the copy changed all the
  same, whatever let it through, the review is `failed`. Agents' settings, hooks, servers and instructions in
  the copy are those from before the change, so the author can't have its reviewer's provider start something,
  or tell it what to say.
- **I-O3** Nothing the reviewer wrote is lost, unless the user cancelled or the engine crashed. A finding whose
  lines aren't in the Receipt's diff is kept on no line and says which place it named. What can't be read as
  findings is kept word for word with the review.
- **I-O4** A review changes nothing but itself and its findings. It makes no Receipt, check result, verdict or
  Desk entry, and it never holds back Keep or Land.

---

## 10. Engine

### 10.1 Engine process

| # | From | Event | Guard | To | Effects |
| --- | --- | --- | --- | --- | --- |
| E1 | — | process start | — | `locking` | take OS file lock `~/.mythra/code/engine.lock` (per user + profile) |
| E2 | `locking` | lock busy | — | exit code `LOCKED` | the shell re-probes `/health` |
| E3 | `locking` | lock acquired | — | `migrating` | refuse DB with newer schema (exit `SCHEMA_NEWER`); back up DB before any migration; run migrations forward |
| E4 | `migrating` | done | — | `recovering` | §10.4 |
| E5 | `recovering` | done | — | `ready` | bind loopback port; write `engine.json` (new `instanceId`, `bootstrapSecret`); `/health` returns `ready` |
| E6 | `ready` | idle condition holds for `T_idle` | `!keepRunningInBackground` | `stopping` | — |
| E7 | `ready` | `/admin/drain(wait)` or `engine.drain(wait)` or newer shell | — | `draining` | gate closed (§4.3); `engine.notice(draining)`; running work continues |
| E8 | `ready` | `drain(stop)` (tray "Stop running work") | — | `draining` | stop all turns (T14), Run sessions (S6), checks (K8), second opinions (O4) |
| E9 | `draining` | no turn in `starting/running/stopping`, no running check, no running Run session, no Land `checking`/`landing`, no running second opinion | — | `stopping` | — |
| E10 | `stopping` | — | — | exit 0 | close WS with `4009`; flush; remove `engine.json`; release lock (Job Objects kill remaining children) |
| E11 | `*` | crash | — | (dead) | next start runs §10.4 |

**Idle condition:** zero connected clients **and** no turn in `queued/starting/running/stopping` **and** no
running check, Run session, Land, second opinion or open terminal **and** no `open` request on a live turn **and** no
follow-up waiting on a time (`afterDelay`, [followups.md](followups.md) §4.1). Persisted-only
decisions (an `unresolved` turn, a held queue) do not keep the engine alive; they survive restarts.

### 10.2 Shell bootstrap (attach or start)

| # | Step | Outcome |
| --- | --- | --- |
| B1 | Read `engine.json`; `GET /health` | — |
| B2 | Health ok, same version, `ready` | **attach**: ticket → `hello` |
| B3 | Health ok, older version | `POST /admin/drain(wait)`; wait for it as in B8; done when the PID from `engine.json` exits **and** its exe path and start time matched (verified); then B5 |
| B4 | Health ok, newer version | show "This window is older than the running engine" and connect only if `hello` negotiates a version; never stop the newer engine |
| B5 | No health response, or no `engine.json` | spawn the engine detached from the window (no console, own process group, null stdio, redacted rotating log); poll `/health` up to 10 s |
| B6 | Spawned engine exits `LOCKED` | another start won the race: back to B1 |
| B7 | The PID is verified but nothing answers for 10 s | the page says that the engine doesn't answer and to restart the computer if it stays like this, with **Retry now**. The shell goes on asking, and never ends that process |
| B8 | Health ok, `draining` or `stopping` (Quit › Wait, and the app opened again) | wait for its verified exit, then B5. No limit of the shell's own: the engine has one (E9). The page says "Finishing the last session's work…" with the engine's `activeWork` and `openRequests`, asked every second. **Stop them**, once confirmed, sends that engine `drain(stop)` (E8), and the wait goes on until it's gone |

What B7 and B8 wait for goes to the page as `ShellEngineWait` (`packages/protocol/src/shell.ts`), an event and a
command, so the banner shows what the shell reports. Closing the window or quitting during B8 ends the wait and the
shell at once. The old engine hears nothing of it and goes on, and no new one starts (PLATFORM-112). Stop them goes
only to the engine that's waited for, with its own secret, so its successor can't get it. It's asked, never killed.

Tray **Quit** asks: **Wait for running work** (`drain(wait)`, then quit shell), **Stop it** (`drain(stop)`),
**Leave it running** (quit shell only; the engine sets `background` until idle).

**Closing the window** (M3.23) follows `settings.window.onClose`, which the shell reads from its
`settings` subscription (absent, or not yet received: `quit`):

- `tray`: hide the window; nothing else changes.
- `quit`: read `/admin/status`. With no `activeWork`, `drain(wait)` (the engine exits at once; work that
  starts in the meantime still finishes) and quit the shell. Otherwise one dialog:
  - **Leave them running**: hide the window, as `tray` does. The engine isn't told anything.
  - **Stop them and quit**: `drain(stop)`, then quit the shell. Stopped turns end `interrupted` through
    E8/T14, or by §10.4 recovery if the engine dies first, so they show as interrupted on the next launch
    either way.
  - **Cancel**: nothing happens. Escape, the dialog's close button and an answer the shell doesn't know count
    as this (PLATFORM-022).

### 10.3 Update (2.x → 2.x)

Shell: B3 drain → verified exit → install → relaunch → B5. The installer never kills by image name.

Installer and uninstaller (Windows, M7.3): before any file changes, setup reads the engine's running
work (`/admin/status`) and, if there is any, asks **wait** / **stop** / **cancel** (silent setup with
work running stops and changes nothing). It then asks the shell to quit, sends `drain(mode)`, and waits
for the verified exit within a hard limit (wait 600 s, stop 90 s). At the limit it stops with nothing
changed and never kills. Then it takes the old program files away, all or none (PLATFORM-025), and only
then writes the new ones. An uninstall keeps the user's data unless they tick its box and say yes once more.
Then 2.0's own data goes, after the program. 1.x's stays either way (PLATFORM-043). Details:
[apps/desktop/README.md](../../apps/desktop/README.md#setup-install-update-uninstall-m73).

Updater (Windows, M7.5), in a build with an update feed. It checks the feed 1 s after the app opens, every
6 hours, and when the user asks; nothing is downloaded before the user says yes. Then, in this order:

1. Download the installer and check its signature, which must also name the version offered.
2. With work running, ask **wait** / **stop** / **cancel**.
3. Hold: from here the shell starts no engine, so nothing takes the drained one's place.
4. B3 drain in the chosen mode → verified exit, within setup's limits (wait 600 s, stop 90 s).
5. Start setup and exit. Setup goes on as described above, normally with nothing left to drain, and then
   opens the new version → B5.

A refusal, Cancel or a failure before the engine has exited leaves the running version as it was. When a
drain hits its limit the hold ends, and the shell starts an engine again once the draining one is gone.
Details: [apps/desktop/README.md](../../apps/desktop/README.md#updates-m75).

### 10.4 Crash recovery (state `recovering`, one transaction per thread)

| Found in DB | Process check | Becomes |
| --- | --- | --- |
| Turn `queued` | — | stays `queued`; thread hold `engineRestart` |
| Turn `starting`, `delivery = notSent` | — | `queued`; thread hold `engineRestart` |
| Turn `starting`, `delivery = inFlight` | — | `unresolved`, `delivery = unknown` (T13) |
| Turn `running`/`stopping` | provider process gone | `interrupted` (`engineLost`); terminal effects; Desk entry |
| Turn `running`/`stopping` | provider process alive (verified) | `interrupted` (`engineLost`); checkout `quarantined` (L7) |
| Turn `unresolved` | — | unchanged |
| Request `open`/`claimed` | — | `expired` / `undelivered`. A paid launch's approval (C2) stays `open` while the launch waits: the engine asked for it and answers it itself |
| Queue entry `pending` | thread had a non-terminal turn | `held` (`engineRestart`) |
| Queue entry `pending` after clean drain | — | `pending` (Q12) |
| Queue entry `dispatching` | — | `pending` (the transaction never committed a turn) |
| Queue entry `dispatching` with `steer` | — | `held` (`deliveryUnknown`): the steer may have been written (Q16) |
| Check run non-terminal | — | `cancelled` (`engineStopped`) |
| Second opinion `running` (§9.6) | — | `failed` (O5); never started again |
| Run session non-terminal | — | `lost` |
| Terminal non-terminal | — | `closed` |
| Child task non-terminal | — | follows its child's turn: ended by the rows above → `interrupted` (C9); `queued` again, since nothing had been sent → `queued`; ended before the engine died → that outcome. `awaitingLaunchApproval` stays; an approval given and not yet acted on is applied, and the turn it creates waits behind the `engineRestart` hold |
| Wake `planned`/`dispatched` (subagents.md §4.6) | — | `planned`, or being steered into the parent's turn → `held`; its run created → `delivery_unknown`, and that turn's row says what became of it; nothing in it but requests → `superseded`. Results and fired follow-ups no wake had claimed join the parent's held wake |
| Child request route (`child_requests`) not closed | — | `closed`, outcome `expired` ("the engine restarted"), before any wake is planned or held: its request expired with the child's session (row above), so it's never re-delivered (I-R6) |
| Lease `held` | writer not alive | `free`, with its stored members: the rows above end their turns |
| Undo notice `running` (protocol.md §6 "Undo this turn") | — | `interrupted`: some files may have gone back; Redo puts them back from its backup snapshot |
| `Thread.land` `checking`/`landing` (protocol.md §6 "Land") | — | A folder whose files had moved and its branch not yet is put back first (GIT-032). A merge whose target has the commit did land → `landed`, its cleanup not done and the inventory saying so, and a notice when the plan item it was to tick isn't ticked. Then the user's own changes: a commit of them that the branch has gets its index update, and what was set aside goes back, or stays in the stash as `kept` (GIT-050). Any other → `interrupted`; a push or pull request still at `intent` → `unknown`, looked up only by `land.refresh`, never redone. Its leases are freed with the others |
| A plan item's tick (`plan.tick`, protocol.md §6 "Plans") | — | The same: a plan's folder that had moved and its branch not yet is put back (GIT-032), and the item can be ticked again |
| Snapshot ref without a row | — | garbage-collected once it's an hour old: only this engine's own, which name it, a check's included. The snapshots of threads the user removed go the same way, also when their project was removed. A check's from before those named an engine: once it's a day old, whichever engine made it |
| Temporary index (a snapshot's, Keep's, Undo's) | — | its folder in the temp folder goes once it's a day old, with the next engine's first one |
| Checkout `setup = pending` | — | what was made of the worktree goes, and it's made again (GIT-028) from the base it was asked for: a sub-agent's from its parent's folder, a hand-off's from its pinned snapshot, a sibling attempt's from the task's base and never the branch's tip, a plan item's from the commit it was sent from |
| Disposable trees (I-K8) | — | deleted, with Git's registration of them |

Clean drain marks the DB `cleanShutdown = true`. That decides only about queue entries that wait (Q11, Q12). A
turn that wasn't sent is held either way, so the user sees it before anything goes out.

### 10.5 Invariants

- **I-E1** One engine per user and profile (OS lock); the engine is the only writer of `mythra.db`.
- **I-E2** Changes are published only after commit; a client never sees an uncommitted state.
- **I-E3** The engine never listens beyond loopback.
- **I-E4** Drain never kills running work unless the user chose Stop; idle exit never happens with work
  running or a live decision pending.
- **I-E5** Recovery never resends anything: every uncertain send becomes `unresolved`, every unsent one waits
  behind a visible hold.
- **I-E6** No process is ever killed by image name or an unverified PID.
- **I-E7** A full disk closes the dispatch gate and is shown (`engine.notice(diskFull)`); nothing is dropped
  silently.
- **I-E8** The engine refuses a database with a newer schema and backs up before every migration.

---

## 11. Thread activity (derived)

`Thread.activity` is computed by the engine (never by clients), first match wins:

| Order | Condition | Activity |
| --- | --- | --- |
| 1 | active turn `unresolved` | `unresolved` |
| 2 | an `open` request on the thread not routed to a parent agent (R9), or a child task `awaitingLaunchApproval` | `waitingOnYou` |
| 3 | thread hold set, or head queue entry `held` | `held` |
| 4 | active turn `stopping` | `stopping` |
| 5 | active turn `running` | `running` |
| 6 | active turn `starting` | `starting` |
| 7 | active turn `queued` | `queued` |
| 8 | a check run of the thread non-terminal | `checking` |
| 9 | turn ended, delegated children still active | `waitingChildren` |
| 10 | otherwise | `idle` |

A second opinion isn't an activity of its thread: it reads a copy, and the thread can go on meanwhile.

Desk bucket mapping (protocol `DeskEntry.bucket`): 1 ← `unresolved`, `waitingOnYou`, `held`, quarantined
checkout, reached budget, provider signed out, held child results or follow-ups (`childResultsHeld`); 2 ← latest receipt has a `failed`/`errored`/`timedOut` check
(a check that ran again since counts by its newest run on the attempt, unless that was cancelled; so
does one that first ran after the receipt);
3 ← `review = unreviewed` and `idle`; 4 ← `starting`, `running`, `stopping`, `queued`, `checking`,
`waitingChildren`, and a thread with nothing else on the Desk that owns waiting follow-ups
(`followUpWaiting`). Waiting follow-ups never add a bucket of their own to a thread that has an
entry: they ride on its first entry as `waitingOn` (followups.md §7).

**Finished and seen** (`core/src/engine/attention.ts`, table `thread_attention`, schema v21). When a thread's work
is over (the end that `FinishedWork` announces, protocol.md §5.10), the step keeps it and the thread gets a `finished`
entry: bucket 2 if it went wrong, else 3. It goes when the thread is seen (`thread.seen`), works again, is
archived, or its review is settled (kept, discarded, marked reviewed). An end that was seen stays seen when
the same one is announced again. `thread.seen` also marks the thread's bucket-1 entries as `seen`: they stay until
answered, but no longer count as new. A request that comes later isn't seen.

`waitingChildren` comes from the engine's own record of the thread's sub-agents: each launch and each end refreshes
the owner's entries, so a thread whose turn ended stays `running` here until they're done, and only then finishes.

A thread without an entry has nothing for the Desk to say, and clients don't list it there.
