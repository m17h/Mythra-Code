# Lifecycle reducers: notes (M1.2)

Choices made where `docs/spec/lifecycle.md` is ambiguous or disagrees with `docs/spec/subagents.md`.
Where the two disagree on child tasks, subagents.md wins: lifecycle.md §8 itself names it authoritative
for the delegation reducer. Each item below is a candidate fix for the specs.

## Contradictions

1. **C1 refusals.** lifecycle.md C1 says a launch that fails its guard becomes `launchDenied`. subagents.md
   §8 (F2–F5) says the call is refused and **no task row** is created. `launchChildTask` returns a
   rejection with the `McpErrorCode` (`parent_not_active`, `depth_limit`, `fanout_limit`,
   `run_launch_limit`, `billing_ambiguous`, `spending_limit`). `launchDenied` happens only from
   `awaitingLaunchApproval`, by denial or by a Stop.
2. **C8 final status.** lifecycle.md C8 says every cancel ends `cancelled`. subagents.md says a Stop ends
   the child `interrupted` (§5.3 "the parent is woken with `interrupted`", F17, test 13 "every descendant
   is interrupted"). Chosen: `toolCancel` → `cancelled`; `userStop` and `cascade` → `interrupted`. If the
   child's turn completed before the stop landed (T20), the task is `completed`.
   Delivery: `toolCancel` and `cascade` set `delivery = disposed` at once, so they never wake the parent
   (§5.3 step 3, test 13). A Stop pressed on the child itself keeps delivery, so the parent is woken.
3. **Q11 guard.** Q11 says "thread had a turn in `starting`/`running`"; the §10.4 table says "thread had a
   non-terminal turn". The reducer takes the engine's `threadHadNonTerminalTurn`, the broader §10.4
   reading, so a queued or unresolved turn also holds the queue after a crash.

## Gaps filled

4. **T1 guard and retries.** T1 requires an empty queue "or this is Q4". A retry (T25) also bypasses it:
   `createTurn` allows `origin = retry` with entries waiting, and T25 does not emit
   `dispatchNextQueueEntry`, so the retry goes before queued messages.
5. **Process exit outside `running`.** Not in the table:
   - `starting` with `delivery = notSent` → `failed` (`crash`). Nothing was sent (subagents.md F11).
   - `starting` with `delivery = inFlight` → T13 (a process exit is a transport break).
   - `stopping` → `interrupted` (`processExited`), with `bumpGeneration`.
   - `transportBroken` in `running`/`stopping` is treated like a process exit.
6. **Activity before the start ack.** §3 says any event for this `providerTurnId` proves acceptance.
   `providerActivity` in `starting`/`inFlight` is handled like a start ack (T9/T10).
7. **Order of terminal effects.** §2.1 runs first, then the row's own effects, then
   `dispatchNextQueueEntry` last, so a hold is cleared (T4, T26, T27) before the queue is offered.
   Recovery's terminal transitions (§10.4) never emit `dispatchNextQueueEntry`, because dispatch opens
   only after E5 (I-E5). `captureEndSnapshot` is skipped for a turn cancelled while still `queued`.
8. **Shared leases.** S5, S9 and S10 list no effect, but every live end of a Run session emits
   `releaseSharedLease` (S7 does). S11 (`lost`) doesn't: the engine is gone, and §10.4 frees leases.
   K9 (`errored`) also releases the writer lease.
9. **Quarantined checkout.** An acquire on a quarantined lease waits (turns, checks) or fails with
   `CHECKOUT_QUARANTINED` (git ops), as L6 does for a held one.
10. **L10** "held(handoff same)" is read as: the lease is held by the `handoff` git op. `handoff.start`
    then moves it to the target thread's group with the target's first turn as its member.
11. **S3 rejected.** The session is "removed". The machine uses a local status `removed`; the store
    deletes the row, and it never reaches the wire.
12. **Freshness** returns every applicable stale reason, not only the first, because the protocol's
    `Freshness` carries `reasons[]`.
13. **Engine drain.** `drain(wait)` can be upgraded to `drain(stop)`; never the reverse. E3 backs up the
    database only when migrations will run (older schema). `SCHEMA_NEWER` releases the lock on exit.
14. **L5 and shared holders.** L5 applies to a turn of *any* thread that wants a checkout a check run
    holds, not only the check's own thread (a check must never run while any agent can write the
    folder, I-K3). The acquire doesn't displace the check: the state stays `held(checkRun)` and the
    effects are `cancelCheck(superseded)` then `requesterWaits`. The check run kills its tree and
    releases; that release wakes the waiting turn, so "cancel then hand over" holds literally. The
    `remove` git op is refused (`LEASE_BUSY`) while Run sessions or terminals hold the checkout
    shared. §10.4 recovery zeroes the shared holders, since no Run session or terminal survives an
    engine restart.

## Conventions

- Reducers return `{ ok: true, state, effects }` or `{ ok: false, rejection }`; they never throw.
  Rejection codes reuse protocol `ErrorCode` and `McpErrorCode` where one fits, else `illegalTransition`
  or `guardFailed`.
- A stale timer (`T_startAck` after the ack, `T_stopGrace` after the end, …) is accepted and changes
  nothing, so the engine never has to cancel timers atomically. Provider events from another runtime
  generation return the state unchanged with a `recordDiagnostic` effect.
- Reducers check `expectRev` but don't bump `rev`; the store does that on commit.
- Time never enters a reducer except as event data. Holds, `since` and `endedAt` are stamped by the
  engine with the transaction's time.
- Wake states are camelCase locally (`deliveryUnknown`); `parent_wakes` is not a wire entity.

## What isn't here

- Budgets, Run sessions and terminals, wakes, check runs and the engine process have no reducer here: the code
  that runs them is their implementation (lifecycle.md §1 says where). Notes 8, 11 and 13 are about how the
  spec's rows were read, and hold for that code too.
- Crash recovery is each machine's `engineRecovered` event; `engine/recovery.ts` applies them, one
  transaction per thread, and `delegation/recover.ts` does so for child tasks.
