# Backend/UI split: design and first slices

## Implementation status

The [application runtime](../../src/lib/desktopRuntime.ts) owns command
reservations, the optional LAN host and one
[workspace session](../../src/lib/engine/workspaceSession.ts). A renderless
coordinator publishes committed callbacks. A separate
[desktop client](../../src/lib/desktopPresentation.tsx) subscribes to the latest
view. Reloading the interface replaces its entire React root. Explicit
background mode releases that root and the status icon brings it back.
Ordinary Close retains the mounted interface when background operation is on.
The coordinator and client still share the main webview’s JavaScript realm.

Provider intake, turn execution, child agents, tools, transcript saves,
checkpoints, schedules and workflows have application lifetime. The
[automation store](../../src/lib/engine/automationStore.ts) loads saved plans
and run history once, publishes edits synchronously and retains in-flight
records even when completed history reaches its limit.

One [turn dispatch service](../../src/lib/engine/turnDispatch.ts) reserves a
thread synchronously until its provider acknowledges the start or a fresh
terminal receipt proves the turn already ended. An older reply cannot release
a replacement reservation.

The [workspace registry](../../src/lib/engine/workspaces.ts) owns the project
list, desktop selection, Chats location, settings, child policies and thread
delegation choices. Settings and project changes use the existing storage keys
and adopt changes from paired devices. The desktop subscribes to one snapshot.
[Provider settings](../../src/lib/engine/providerSettings.ts) resolve project,
draft and conversation choices. [Parent follow-ups](../../src/lib/engine/parentExecution.ts)
look up the original thread and checkout before probing the provider account
and compare the current choices again after the probe.

The [thread registry](../../src/lib/engine/threadRegistry.ts) owns the nine
persisted thread fields. [Renderer ports](../../src/lib/engine/rendererPorts.ts)
serve the desktop and the optional LAN host. Only enabling sharing opens the
host bridge. Desktop sends, steering, Stop, approvals, live Codex answers
and queue actions use the [local command transport](../../src/lib/engine/desktopCommands.ts).
The transport reserves a command before calling its handler. Handlers check
the draft, thread, turn, request or queue row that was on screen. The paired
host keeps its own authenticated journal and native permission checks. Local,
phone and paired-device answers reserve the same live request before writing.

The [native Codex host](../../src-tauri/src/engine_turns.rs) tracks active
turns and retains up to 512 unacknowledged outcomes per runtime. After
subscribing, [Codex intake](../../src/lib/engine/codexRecovery.ts) reads those
identities without starting a provider. A fresh live transition wins a race
with that read. Acknowledgement requires matching runtime, thread and turn
IDs. [Transcript recovery](../../src/lib/engine/codexTranscriptRecovery.ts)
reads the latest turns from that same runtime. Pinned native reads cannot
start or retry on a replacement process. The host also guards overlapping
starts across renderer lifetimes.

[Queue delivery](../../src/lib/engine/turnRunner.ts) waits for the target
conversation to recover. New local rows record the workspace ID, logical
folder, execution folder and provider. Rows that predate those fields can
only establish current ownership when the conversation opens. A malformed
target stays blocked. [Unattended queue recovery](../../src/lib/engine/queueRecovery.ts)
requires the authored instruction, subscriber identity, execution settings,
checkout and prior successful turn to match. Local delivery claims are flushed before dispatch
and a restored claim requires a user retry. [Checkpoints](../features/checkpoint-recovery.md)
wait for provider ownership before closing a surviving run.
The [transcript service](../../src/lib/engine/transcriptSaves.ts) owns
batched writes and retries across view remounts. All three providers
use [shared completion handling](../../src/lib/engine/turnEffects.ts).
Claude and Cursor can recover recent events through the [native journal](../features/provider-recovery.md).
Rust supplies [automation ticks and single-use receipts](../features/automation-engine.md).
A new renderer can claim the next untouched command of an eligible automatic
workflow. The running renderer must consume the same receipt to advance.

Rust retains up to 128 unclaimed, validated child requests in memory. The
main webview receives a wake-up, discovers outstanding IDs on attachment and
on ticks, then claims each payload once before handling it. Original deadlines
still apply. The LAN host uses a page ticket and controller number to retire
old publishers. Only [eligible reads](../features/remote-lan.md) can transfer
to a reattached host.

### What owns a reconnect

The [native runtime supervisor](../../src-tauri/src/runtime_supervisor.rs)
can initialize a replacement Codex process without a renderer. It checks the
failed process identity under the server lock, honors restart and account
reservations, and uses the same quit fence as other providers. It does no
turn or tool replay. The [workspace runtime](../../src/lib/engine/codexRuntime.ts)
matches lifetime events and missed cutoffs to their owners, retires stale
approvals and interrupts affected checkpoints. Process observation uses a
read-only native identity lookup. The [completion service](../../src/lib/engine/turnEffects.ts)
deduplicates outcomes independently of view reattachment.

The [desktop timeline client](../../src/lib/engine/timelineClient.ts) reads
a single thread snapshot, then subscribes to ordered changes. A gap or new
stream epoch requires a fresh snapshot. In-process frames share immutable
rows and preserve paging boundaries. Standard transport frames keep compact
deltas. The [phone companion](../../src/lib/engine/mobileCompanion.ts)
only publishes the existing opt-in, single-thread subset and rechecks live
request identity when a response arrives. It never exposes the full desktop
stream.

The design draws on [T3 Code’s workspace ownership model](https://github.com/pingdotgg/t3code/blob/main/docs/internals/01_architecture.md)
and [shared client runtime](https://github.com/pingdotgg/t3code/blob/main/packages/client-runtime/README.md).
Mythra keeps its Tauri host, local storage and explicit access boundaries.

### Remaining work

The native process retains active providers and recovery records during a
webview crash. TypeScript orchestration pauses until a replacement reconnects.
The controller still uses React for provider readiness, draft preparation,
navigation and other adapters. Moving the controller into another process or
webview requires replacing its view closures with serializable state and
commands. There must be only one owner of intake and LAN leases.

The rest of this document captures the starting architecture and staged migration.
Its file locations and line references describe the original design.

## Why

Thread and turn logic lives in the main window's React tree. Three problems
follow from that:

1. **Work is tied to the visible window.** Provider processes are owned by Rust
   and keep running, but everything that interprets their output runs in the
   webview: event normalization, approvals, transcript saves, queues, timed
   prompts, sub-agents, schedules and workflows. If the page reloads or its
   WebContent process crashes, Claude and Cursor events are emitted to nobody.
   Pending approvals vanish from the queue, bridge tool calls wait out their
   relay timeouts, and the 30 s schedule and workflow clocks stop. Recovery
   today is partial. `useThreadHealth` replays only the terminal receipt, and
   `retireUnclaimedChildAgentSpawns` fails provisional children with "The app
   reloaded before this sub-agent's first turn was sent".
2. **Remote LAN mode and the agent bridge both depend on the React tree.**
   Remote work goes through `remote-host-request`, which Rust emits only to the
   `main` window (`window_is_host`, `src-tauri/src/remote/hostbridge.rs:127`).
   It is then answered by adapters that `App.tsx` assembles from refs and live
   state (`App.tsx:9578-9925`), and only while hosting is on. Every
   `mythra_agents` and theme tool call is relayed to the webview as
   `child-agent-request` (`relay_to_app_inner`, `src-tauri/src/agents.rs:2658`)
   and executed by `useChildAgents.handleRequest`.
3. **No browser client is possible.** A browser has no Tauri IPC and no access
   to the React tree's memory. Without an engine boundary there is nothing for
   it to talk to.

The goal is an **engine**: the thread registry, turn lifecycle, provider
intake, approvals, queues, sub-agents, schedules and workflows, with no React
dependency. It is reached only through a command API and a sequenced event
stream. The local UI, remote viewers, agent tools and a future browser client
are all clients of that one boundary.

## Original ownership map

"Pure" means plain TypeScript with no React, Tauri or store access. "Renderer
singleton" means no React, but the module holds module-level state, writes the
Zustand task store or calls `invoke`/`listen`. That works only when exactly one
copy runs in one JS realm. "React-bound" means hooks, refs or component state.

### Thread registry

| Concern | Where it lives today | Kind |
| --- | --- | --- |
| Visible thread list, active thread | `useState` in `App.tsx:891-892`, rebuilt by `reconcileWorkspaceThreads` (`src/lib/threadList.ts`) | React-bound |
| Sidebar index incl. titles (`kiwi.knownThreads`) | `knownThreadsRef`; written by `rememberThread` (`App.tsx:2859`) and `forgetThreadSidebarEntry` | React-bound |
| Project binding (`kiwi.threadProjects`) | `threadProjectBindingsRef`; `bindThreadToProject` (`App.tsx:2851`) | React-bound |
| Worktree binding (`kiwi.threadWorktrees`) | `usePersistedState` in `App.tsx`; `persistThreadWorktrees` | React-bound |
| Pinned / archived (`kiwi.pinnedThreads`, `kiwi.archivedThreads`) | `usePersistedState` in `App.tsx`; `toggleThreadPin` (`:7814`), archive (`:7560-7590`), `deleteThreadRecord` (`:7683`) | React-bound |
| Per-thread model, reasoning, execution prefs, handoffs | `usePersistedState` in `App.tsx` (`kiwi.threadModels`, `kiwi.threadReasoning`, `kiwi.threadExecutionPreferences`, `kiwi.threadHandoffs`) | React-bound |
| Manual and automatic titles | `renameThread` (`App.tsx:7400`): `thread/name/set` for Codex, `renameLocalTranscript` for Claude and Cursor; queue in `useAutomaticThreadTitles` refs | React-bound |
| Helpers | `threadList.ts`, `threadArchive.ts`, `threadTitles.ts`, `worktrees.ts` | Pure / invoke wrappers |
| Durable storage | Generic key/value `app_state` table (`state_write` and friends in `persistence.rs`); localStorage is the immediate cache (`storage.ts`, 64 durable keys) | Native |
| Second writer | Remote hosting commits the same keys natively (`withRemoteStateCommit`, `rowStateActions.ts`) and pushes them back through `subscribeRemoteStateAdoption` | Renderer singleton |

### Turn lifecycle

| Concern | Where it lives today | Kind |
| --- | --- | --- |
| Start, steer, stop, queue pump, timed-prompt clock | `useTurnRunner` (`src/hooks/useTurnRunner.ts`, about 3k lines, 57 hook calls). It takes a 98-field `TurnRunnerContext` bag of App state, refs and setters | React-bound |
| Turn state, messages, activities, approvals, queued turns, parent runs | Zustand `useTaskStore` (`src/lib/taskStore.ts`); persists `kiwi.queuedTurns`, `kiwi.parentRuns` | Renderer singleton (`create` from `zustand`; actions do not need React) |
| Approval answers | `respondToApproval` (`App.tsx:7357`) routes by method to `codex_respond`, `claude_permission_respond`, `cursor_permission_respond` or the settings proposal | React-bound |
| Question answers | `answerQuestions` (`useTurnRunner.ts`) | React-bound |
| Stop with children | `stopTurnAndChildren` (`App.tsx:7081`) uses `stopWithChildren.ts` and `providerStopIntent.ts` | React-bound, with singleton helpers |
| Turn-completion effects | `onTurnCompleted` callbacks in `App.tsx` (about 4539-4776): checkpoint finalize, auto-archive, usage and cost, OS notification, preview update, diff refresh, transcript flush | React-bound |
| Other turn starters | `childRun.ts` (children), `useScheduler.ts` (Codex only), `useWorkflowEngine.ts` all call `startClaudeTurn` / `startCursorTurn` / `rpc("turn/start")` directly, **not** through `useTurnRunner` | Mixed |

### Provider runtimes and intake

| Concern | Where it lives today | Kind |
| --- | --- | --- |
| Codex App Server process, JSON-RPC pending map, server-request identities | `spawn_server`, `RuntimeState`, `server_requests` in `src-tauri/src/lib.rs`; emits `codex-event` / `codex-events` / `codex-runtime` | Native |
| Claude CLI, one process per turn | `claude_turn_start` (`lib.rs`); `ClaudeState.turns`, `control_requests` (ids only); emits `claude-event` / `claude-events` via `emit_claude_event` (`lib.rs:6728`) and the batch flush | Native |
| Cursor ACP | `cursor_turn_start` (`src-tauri/src/cursor.rs`); `server_requests`; emits `cursor-event` / `cursor-events` | Native |
| Automatic approval answers (full access, read-only, unattended, theme tools) | Rust, before emitting | Native |
| Event normalization | `routeCodexEvent` (`codexEvents.ts`), `routeClaudeEvent` (`claudeEvents.ts`, 1.7k lines, about 15 module maps), `routeCursorEvent` (`cursorEvents.ts`). They write `useTaskStore` directly and call `invoke` (audit, receipt ack) | Renderer singleton. **No React, but not pure.** |
| Event subscription | `useCodexEvents` (Codex runtime-admission gate plus a 512-entry early-event buffer), `useClaudeEvents`, `useCursorEvents`. Each is a thin `useEffect` plus context ref | React-bound (thin) |
| Codex runtime ownership | Second `onCodexEvent` listener and `codex-runtime` handler in `App.tsx` (about 5103-5200) | React-bound |
| Stop bookkeeping | `providerStopIntent.ts`, `cursorTurnOwnership.ts` (module maps) | Renderer singleton |

### Transcript persistence

| Concern | Where it lives today | Kind |
| --- | --- | --- |
| Codex history | App Server rollout files; read through `thread/read` and `thread/turns/list` | Provider |
| Claude/Cursor transcript writes | `localTranscriptPersistence.ts`: per-thread operation queue, generation/head/tail write tokens, `local_transcript_*` commands | Renderer singleton |
| Save scheduling | `createTranscriptSaveScheduler` (`transcriptSaveScheduler.ts`: 900 ms coalesce, 5 s ceiling, bounded retries) | Pure (timers only) |
| Wiring | `useTranscriptSaves` (`src/hooks/useTranscriptSaves.ts`), with the save callback built in `App.tsx` from thread records and `cursorSessionIdsRef` | React-bound |
| Close flush | `useFlushOnClose` plus native `close_guard.rs` | React-bound, native watchdog |
| SQLite | `persistence.rs` (`app_state`, `local_transcript_*` tables) | Native |

### Sub-agents, schedules, workflows

| Concern | Where it lives today | Kind |
| --- | --- | --- |
| Orchestrator, all bridge tools | `useChildAgents` (4.9k lines, about 50 refs); handlers `spawnChild`, `collectChild`, `cancelChild`, `sendToChild`, `messageParent` and others | React-bound |
| Policies and links | `kiwi.childAgentPolicies`, `kiwi.childAgentLinks`, `kiwi.nativeAgentLinks`, `kiwi.threadSubagentSettings`, held in `App.tsx` | React-bound |
| Child turn start | `childRun.ts`, `childAgentSessions.ts` (in-memory registration maps) | Renderer singleton |
| Mailbox | `childAgentMailbox.ts` (module store, `kiwi.childAgentMailbox`) | Renderer singleton |
| Parent-run state machine | `parentRun.ts` | Pure |
| Parent-run recovery | `parentRunRecovery.ts`; 30 s poll in `App.tsx` | Renderer singleton |
| Bridge transport, sessions, slots, pending relay | `agents.rs` (stdio MCP, then loopback axum, then `child-agent-request` to all webviews) | Native, and survives a reload |
| Schedules | `useScheduler` (`setInterval` 30 s; `kiwi.scheduledTasks`, `kiwi.scheduleRuns` in App) | React-bound |
| Workflows | `useWorkflowEngine` (`setInterval` 30 s; `kiwi.workflows`, `kiwi.workflowRuns` in App); `workflows.ts`, `schedules.ts` | React-bound / pure |

### Remote hosting

| Concern | Where it lives today | Kind |
| --- | --- | --- |
| Transport, TLS, grants, op journal (`remote_op_journal`), timeline rings, lease generations | `src-tauri/src/remote/*` | Native |
| Request dispatch, projections, frame publishing | `src/lib/remote/host/*` (about 10k lines): `HostDispatcher`, `createRemoteWork`, `HostPublishers` | Renderer singleton |
| Adapters into app state | `HostSources`, `StopActionSources`, `HostRowActions` and the extended host action set, built inside a hosting-only effect in `App.tsx:9578-9925` | React-bound |
| Frame production | Rust ticks every 120 ms. The renderer drains deltas, snapshots a bounded window, JSON-diffs it (`diffProjection`, `src/lib/remote/host/diff.ts`) and assigns `seq` | Renderer singleton |

**Takeaway.** Most of the hard logic is already React-free in substance: the
routers, the task store actions, `parentRun.ts`, the remote host dispatcher and
the scheduler math. React is mostly glue. That glue is `App.tsx` closures,
`TurnRunnerContext`, the `onTurnCompleted` callbacks and the hook shells of
`useTurnRunner`, `useChildAgents`, `useScheduler` and `useWorkflowEngine`. The
second obstacle is **singleton state**. Routers, stop intents, Cursor turn
ownership and child sessions all assume they run once, in the realm that
receives provider events.

## Options considered

### (a) Port thread and turn ownership to Rust

A Rust core service would own the registry, turn lifecycle, normalization and
orchestration.

- **For:** one durable process; no webview in the loop; the strongest base for
  a browser client; Rust already owns processes, approvals' native identities
  and the remote journal.
- **Against:** about 25k lines of subtle TypeScript would need porting:
  `claudeEvents.ts` 1.7k, `codexEvents.ts` 0.7k, `cursorEvents.ts` 0.6k,
  `taskStore.ts` 2.4k, `useTurnRunner` 3k, `useChildAgents` 4.9k, parent, child
  and mailbox modules about 4k, workflows and scheduler 1.7k, remote host TS
  about 10k. Their invariants (stop epochs, cutoffs, steer lifecycle, held
  results, ownership fences) are encoded in TS and its `.mjs` tests. Two
  implementations would coexist for the whole migration, or there would be a
  flag day.
- **Verdict:** not as the primary move. Rust should take specific *durable*
  responsibilities (event journals, op journal, typed registry tables) where
  that is clearly better, one at a time.

### (b1) Headless TypeScript engine in a dedicated, persistent hidden webview

Extract the engine from React. Run it first in the main webview, then in a
hidden `engine` window that Rust creates at startup and never shows. UI windows
become clients.

- **For:**
  - Runs the existing TS nearly unchanged: `localStorage`, `crypto`, timers and
    `@tauri-apps/api` all work.
  - Same Vite toolchain. `theme-preview.html` already proves a second entry and
    a hidden, focus-less, taskbar-less window on both platforms
    (`src-tauri/src/theme_preview.rs`).
  - A UI reload or UI WebContent crash no longer touches the engine.
  - Fully incremental: every step before the move is a refactor inside one
    realm.
- **Against:**
  - Another webview's memory, to be measured on both platforms.
  - Hidden-page throttling. macOS already has `inactiveSchedulingPolicy` and an
    App Nap hold for hosting. Windows Chromium throttles timers in hidden pages
    and has intensive wake-up throttling, so WebView2 needs browser arguments
    such as `--disable-background-timer-throttling` and Rust-driven ticks.
  - On WebView2, same-origin webviews in one environment may share a renderer
    process, so a separate environment or data directory may be needed for real
    crash isolation.
  - The engine still ends when the app quits, same as today.
- **Verdict:** recommended as the runtime for the extracted engine.

### (b2) JS runtime embedded in the Rust host (V8 via `deno_core`, or QuickJS)

- **For:** no webview; the engine's lifetime equals the process.
- **Against:**
  - No DOM, `localStorage`, `fetch` or Tauri JS API. A host-ops shim would be
    needed for invoke, listen, timers, storage and crypto.
  - V8 adds tens of MB and a long C++ build on both release builders, including
    the Windows SSH builder.
  - QuickJS is slower, lags on language features and is hard to debug.
- **Verdict:** more integration cost than (b1) for the same isolation.

### (c) Bundled Node or Bun sidecar process

- **For:**
  - A real separate OS process with explicit lifetime control. It could
    outlive the UI, and in principle the app.
  - Crash isolation.
  - A mature ecosystem for HTTP and WebSocket servers.
- **Against:**
  - Ships a second JS runtime per platform (roughly 40-100 MB uncompressed) as
    a Tauri `externalBin` per target triple.
  - Each binary must be code-signed and notarized. On macOS it needs a hardened
    runtime with JIT entitlements; on Windows it faces SmartScreen and
    antivirus friction.
  - Updater bundles grow, and the release script that builds both platforms in
    one run gains a moving part.
  - The engine would still have to swap `@tauri-apps/api` for a socket protocol
    to Rust, so most of the extraction work is the same as (b1).
  - Rust already has `axum` and `tokio-tungstenite`, so a sidecar is not needed
    to serve a browser client.
  - An earlier decision kept Node and Python sidecars out of the bundle for
    exactly these size and signing costs, and nothing here changes that
    trade-off.
- **Verdict:** not now. The engine seam keeps it possible later.

### (d) Hybrid: Rust hub plus headless TS engine (recommended)

**Recommendation:** Rust is the hub, and one headless TS engine owns thread
logic:

- **Rust** keeps and extends what it already owns: provider processes,
  transport, authentication and grants, the op journal, event rings, SQLite.
  It becomes the router between clients and the engine. It also gains a
  provider-event journal, so output survives an engine reload.
- **The TS engine** owns thread logic behind `EngineTransport`
  (`src/lib/engine/protocol.ts`). It is extracted from React **in place
  first**, waves 1-3 inside the main webview. **Then it moves** to a hidden
  `engine` webview in wave 4.
- **Clients:** the local UI, remote viewers (through the existing remote host
  code), agent tools and a future browser client. The browser client would be
  served by Rust (`axum` plus WebSocket, authenticated with the existing device
  identity and grants).
- **Durable state migrates to Rust** stream by stream, when it is clearly
  better there. The first candidates are the registry tables and a generalized
  op journal.

Why this fits Mythra:

- It keeps the existing TS normalizers and orchestration, which are the
  largest investment.
- Every slice before the window move is behavior-preserving within one realm,
  so there is no flag day.
- It reuses the remote protocol's proven ideas: explicit targets, `opId` and
  `opSeq` idempotency, `accepted | queued | rejected | uncertain`, epoch and
  seq streams with snapshot-or-replay resume, generation-fenced ownership.
- It adds no new bundled runtime or dependency.
- It works the same on macOS and Windows, apart from the hidden-webview
  throttling flags.

Startup and memory: the engine bundle excludes React, Markdown and xterm, so it
is small. The UI keeps painting from the localStorage cache exactly as today,
and the first send waits on `engine.ready` (wave 4). The extra webview is
the main memory cost. Measure it before wave 4 and budget it in
`docs/PERFORMANCE.md`.

## Boundary API

The full types are in `src/lib/engine/protocol.ts`. They have no React, Zustand,
Tauri or DOM imports, so they can be mirrored by serde types in Rust.

### Commands

```ts
interface EngineCommand<Op extends EngineCommandOp> {
  opId: string; opSeq?: number;   // idempotency; opSeq orders one origin's mutations
  op: Op; args: EngineCommandMap[Op];
  origin: EngineOrigin;           // ui | remote | agent | scheduler | workflow | system
}
interface EngineCommandResult {
  opId: string; state: "accepted" | "queued" | "rejected" | "uncertain";
  threadId?; turnId?; queuedTurnId?; messageId?;
  visibleAt?: EngineCursor;       // stream position where the effect is observable
  error?: { code; message };      // same shape as RemoteWireError
}
```

`EngineCommandMap` contains these ops. Names are identical to the remote
protocol's where the op already exists there.

| Op | Args | Maps to today |
| --- | --- | --- |
| `thread.create` | `workspaceId, provider, model?, reasoning?, permission?, mode?, prompt?` | `useTurnRunner.sendPromptTo` with a new-thread context; remote `prompt.send` without `threadId` |
| `thread.rename` / `.archive` / `.restore` / `.delete` / `.pin` / `.fork` | `threadId, …` | `renameThread`, archive, `deleteThreadRecord`, `toggleThreadPin`; remote row ops via `executeThreadRow` |
| `thread.settings.set` | `threadId, settings: WireExecutionSettings` | `persistThreadModel` / `persistThreadReasoning`; remote `thread.settings.set` |
| `thread.open` | `threadId, before?, limit?` | history hydration (`HostHistory.ensure` / `preparePage`) |
| `prompt.send` | `threadId, prompt` | `RemoteTurnRunner.sendPromptTo` |
| `prompt.steer` | `target: {threadId, turnId}, prompt` | `steerThread` with a `RemoteStopSnapshot` check |
| `prompt.queue` | `threadId, prompt, deliverAt?` | `enqueueTurn` / `queuePromptTo` |
| `turn.stop` | `target, withChildren?` | `stopThreadTurn` / `stopTurnAndChildren` |
| `approval.answer` | `threadId, approvalId, decision` | `respondToApproval` (`App.tsx:7357`) |
| `question.answer` | `threadId, requestId, answers` | `answerQuestions` |
| `queue.remove` / `.retry` / `.steer` | `threadId, queueId, …` | queue actions in `taskStore` and the remote queue ops |

Rules carried over from the remote work contract:

- Every turn-scoped command names its exact target. A target that no longer
  matches is `stale_target`; it never retargets.
- A command never selects a thread or moves anyone's UI.
- A repeated `opId` never runs twice.
- An unconfirmed outcome is `uncertain`, never silently retried.
- Remote origins are stamped by Rust from the TLS-proven device and the current
  grant revision. Clients never send paths, credentials or execution folders.
  Permission increases are checked at delivery, as today.

The remaining remote operations (Studio reads and writes, Git, checkpoints,
worktrees, schedules, workflows, project settings and so on) are added to
`EngineCommandMap` when their owner moves. Until then the remote host keeps
dispatching them itself.

### Event stream

```ts
type EngineStreamKey = "registry" | `thread:${string}`;
interface EngineEventEnvelope { stream; epoch: string; seq: number; at: number; event: EngineEvent }
type EngineEvent =
  | { type: "registry.snapshot"; threads: EngineThreadRow[] }
  | { type: "thread.upserted"; thread: EngineThreadRow }
  | { type: "thread.removed"; threadId; reason }
  | { type: "thread.snapshot"; threadId; frame: EngineThreadFrame /* with reset */ }
  | { type: "thread.frame"; threadId; frame: EngineThreadFrame }
  | { type: "turn.started"; threadId; turnId; provider; origin }
  | { type: "turn.completed"; threadId; turnId; status; durationMs? }
  | { type: "engine.recovering"; reason } | { type: "engine.ready"; protocolVersion };
```

- Each stream has its own `epoch` and gap-free `seq` starting at 1. This is the
  same contract as the remote timeline rings (`src-tauri/src/remote/timeline.rs`).
- `subscribe({ stream, after? })` returns either `replay` (when the resume
  point is still retained) or a `snapshot` at a stated `seq`. A new `epoch`
  tells the client to discard that stream's local state.
- `EngineThreadFrame` has the same structure as the remote `ThreadFrame`:
  status fields, `upsertMessages`, `appendMessageText`, removals, `approvals`,
  `queuedTurns`, `history`, `reset`. Its rows are full-fidelity `ChatMessage`
  and `Activity` objects for trusted clients.
- **The remote host keeps its allowlisted projection.** It maps engine frames
  to wire frames field by field (`projectMessage`, `projectActivity`,
  `projectApprovals`), so nothing crossing the LAN is a copied engine object.
- `turn.started` and `turn.completed` exist so agent tools, schedules and
  workflows can wait on lifecycle without diffing rows. They replace
  `waitForWorkflowTurn`'s and `waitForRootCutoff`'s ad hoc `useTaskStore.subscribe`
  loops over time.
- **Frames must be produced by reference diffing, not JSON diffing.** Task
  store updates are immutable, so a changed row has a new object identity.
  `diffProjection`'s `JSON.stringify` comparison is fine for bounded remote
  windows at 120 ms, but too expensive for every token on full-fidelity local
  streams.

### Transport and ports

```ts
interface EngineTransport {
  command(command): Promise<EngineCommandResult>;
  subscribe(request, onEvent): Promise<{ result: EngineSubscribeResult; unsubscribe }>;
}
interface EngineRegistrySource { rows(): EngineThreadRow[]; subscribe(listener): () => void }
type EngineCommandHandlers = { [Op in EngineCommandOp]?: EngineCommandHandler<Op> };
```

Implementations, in order:

1. **In-process** (wave 1): the main webview's task store and registry are the
   source, and handlers are registered by whoever owns the logic. That is
   `App.tsx` until wave 3. An op without a handler answers `rejected` /
   `unsupported`.
2. **Rust relay** (wave 4): UI windows call `engine_command` and
   `engine_subscribe`. Rust forwards to the `engine` window with a
   generation-fenced lease, as `remote-host-request` does now, and keeps the
   rings.
3. **Network** (wave 5): the LAN link and a browser WebSocket served by Rust
   speak the same envelopes after projection.

## Migration plan

Each wave lists slices. Slices in the same wave run in parallel in separate
worktrees, with disjoint file ownership. They assume the in-flight branches
(agent app tools, multiple PRs per thread, Checkpoints and Worktree folded into
Changes and Git, the Settings and README copy pass) have merged first.

General rules for every slice:

- Behavior-preserving.
- No new dependencies, test frameworks, lint or CI gates.
- New engine modules live under `src/lib/engine/`. They import no `react`,
  `react-dom` or component modules (type-only imports from `../../types` and
  `../remote/wire` are fine).
- `src/lib/engine/protocol.ts` is additive-only during a wave. A slice that
  needs a new type adds it in its own file.
- Verification: `npx tsc --noEmit -p tsconfig.json` shows no errors beyond the
  three that already exist on `main` (`src/hooks/useChildAgents.ts:1393`,
  `src/themePreview/fixtures.ts:22`, `src/themePreview/main.tsx:192`). Rust
  slices also compile (`cargo check` in `src-tauri`).
- Wave 1 never edits `src/App.tsx`. Later waves name one owner of `App.tsx` at
  a time.

### Wave 1: groundwork in parallel (4 slices, no `App.tsx`)

#### Slice 1A: engine thread streams and in-process transport

Owns (all new):

- `src/lib/engine/threadStream.ts`
- `src/lib/engine/replica.ts`
- `src/lib/engine/localTransport.ts`
- `src/lib/engine/index.ts`

Reads (no edits): `src/lib/taskStore.ts`.

Build:

- `createThreadStreams()`. It uses `useTaskStore.subscribe` (outside React) to
  keep, per subscribed thread:
  - an `epoch` (random UUID), a `seq` counter and a bounded ring of
    `EngineEventEnvelope`s (for example 512 frames or 8 MiB, mirroring the
    native ring);
  - frames computed by **reference** diffing of `ThreadTaskState.messages`,
    `activities`, `approvals`, `queuedTurns`, `history` and status fields
    (`appendMessageText` when the same id's text only grew);
  - a `thread.snapshot` on first subscribe, or when a client's resume point
    fell out of the ring;
  - `turn.started` / `turn.completed` when `activeTurnId` /
    `lastCompletedTurnId` change.

  Streams with no subscribers hold no ring and do no work. Subscribing pins the
  transcript (`pinTaskTranscript`) and calls `drainTaskDeltas()` before the
  snapshot, exactly as `HostPublishers.subscribe` does.
- `applyThreadEvent(state, envelope)` in `replica.ts`: a pure reducer that
  rebuilds `{ messages, activities, approvals, queuedTurns, history, status… }`
  from snapshot plus frames, rejecting gaps and epoch changes. This becomes the
  UI-side store in wave 4.
- `createLocalEngineTransport({ registry?: EngineRegistrySource, handlers: EngineCommandHandlers })`
  implementing `EngineTransport`:
  - `registry` stream from the source when one is given;
  - `thread:<id>` streams from `createThreadStreams`;
  - `command` dispatching to handlers, with in-memory `opId` dedupe (bounded
    LRU) and `rejected/unsupported` for missing handlers.

Acceptance:

- No call sites outside `src/lib/engine/`, so there is no runtime change.
- A dev-only self-check, `engineSelfCheck(threadIds)`, is exported from
  `index.ts` and documented in the file header. It subscribes, applies frames
  to a replica for one streaming turn and compares the replica to
  `useTaskStore.getState().tasks[id]` field by field. Running it in a dev build
  against a live Claude and a live Codex turn shows no mismatch.
- A quiet thread produces no frames. Frame size is bounded.

As built (where the code differs from the plan above):

- Tests: `replica.test.mjs` runs directly with `node --test`.
  `threadStream.test.mjs` uses the real task store, so it is bundled first, as
  the remote host tests are (`npx vite build --ssr <file> --outDir <dir>`
  inside the repo, then `node --test <dir>/threadStream.test.js`).
- The task store does not know a thread's provider or who started a turn.
  `turn.started` takes the provider from the registry source and is skipped
  when no provider is known. `origin` is `"workflow"` for workflow-owned
  threads and `"system"` otherwise, until turn starts go through the engine.
- The store merges a reasoning item's summary and content into one `detail`,
  so `appendReasoningText` always reports `source: "content"`. Other activity
  text that grows, such as command output, is sent as a full-row upsert.
- `expiredApprovals` have no `EngineApproval` shape and are not streamed.
- A subscribe snapshot uses no `seq` of its own. It is the state after the
  stream's current `seq`, which is 0 for a new stream. A stream ends as soon
  as its last subscriber leaves, with no grace period. Resuming after that
  gets a new epoch and a snapshot.
- When rows are inserted mid-list or reordered (prepended history, a
  reconciled user echo), the frame is a `reset`. Removals, in-place changes
  and rows added at the end become row ops.

#### Slice 1B: thread registry store

Owns (all new):

- `src/lib/engine/threadRegistry.ts`
- `src/hooks/useThreadRegistry.ts`

Reads: `src/lib/storage.ts`, `src/lib/threadList.ts`, `src/lib/worktrees.ts`,
`src/types.ts`.

Build:

- A vanilla store (`createStore` from `zustand/vanilla`, already a dependency)
  holding the registry keys with their **current storage keys and formats**:
  - `kiwi.knownThreads`, `kiwi.threadProjects`, `kiwi.threadWorktrees`
  - `kiwi.pinnedThreads`, `kiwi.archivedThreads`
  - `kiwi.threadModels`, `kiwi.threadReasoning`, `kiwi.threadExecutionPreferences`
  - `kiwi.threadHandoffs`
- Loads through `loadStored` and writes through `storeValue`, so it shares the
  localStorage cache and SQLite path.
- Adopts native remote commits via `subscribeRemoteStateAdoption`.
- Actions mirror today's mutation sites:
  - `rememberThread`, `forgetThread`, `bindThreadToProject`
  - `setThreadWorktree`, `setPinned`, `archive` / `restore` records
  - `setThreadModel`, `setThreadReasoning`, `setExecutionPreferences`,
    `setHandoff`
- Each action is a pure state transition plus at most one `storeValue` per
  key, with the same write rules as the holder it replaces. As built, the code
  has two holder kinds, and the registry keeps both:
  - `kiwi.knownThreads` and `kiwi.threadProjects` are App refs written with a
    bare `storeValue`. They are never deferred behind a remote commit, and
    `rememberThread`, `forgetThreadSidebarEntry` and the `loadThreads`
    reconciliations write even when nothing changed.
  - The other keys use `usePersistedStateRef`. A write during a remote commit
    is deferred and, for a value update, rebased over the adopted value. An
    identity-equal result is not written.
- As built, `forgetThread` is only the sidebar part (App's
  `forgetThreadSidebarEntry`). App's `forgetThread` also clears runtime
  performance, turn context and questions, and those side effects stay with
  the caller. Execution preferences have a generic `update` plus
  `clearExecutionPreference` (the only local write site). Each action's doc
  comment names the `App.tsx` site it mirrors.
- `rows(): EngineThreadRow[]` and `subscribe()` implement
  `EngineRegistrySource`. Status, unread, waiting, parent and schedule counts
  are not registry data. They come from an optional `liveRowState` port, and
  `refreshRows()` re-emits rows when those inputs change.
- Remote adoption subscribes to all nine keys. App itself never subscribes
  `kiwi.knownThreads`; it reassigns the ref in the row lifecycle's `committed`
  hook. The subscription adopts the same value slightly earlier.
- `useThreadRegistry(selector)` is a `useSyncExternalStore` adapter.
  `useThreadRegistryField(field)` and `useThreadRegistryFieldRef(field)`
  return the same shapes as `usePersistedState` and `usePersistedStateRef`, so
  wave 2's adoption in `App.tsx` is mechanical. The ref is read-only. App
  code that assigns `knownThreadsRef.current` or
  `threadProjectBindingsRef.current` moves to an action instead.

Acceptance:

- No call sites, so there is no runtime change.
- Writing a value through the store and reading it back with `loadStored`
  gives byte-identical JSON to what `App.tsx` writes today for the same input
  (checked manually in a dev build for each key; the recipe is in the module
  header). `src/lib/engine/threadRegistry.test.mjs` checks the same thing,
  plus write counts, deferral and adoption, against transcriptions of the App
  write sites.
- No React import in `threadRegistry.ts`.
- The registry never selects a thread. "Active thread" is UI state and stays
  out.

#### Slice 1C: provider intake outside React

Owns:

- `src/hooks/useCodexEvents.ts`, `src/hooks/useClaudeEvents.ts`,
  `src/hooks/useCursorEvents.ts`
- new `src/lib/engine/providerIntake.ts`
- new `src/lib/engine/host.ts`

Reads: `src/lib/codex.ts`, `claude.ts`, `cursor.ts`, `codexEvents.ts`,
`claudeEvents.ts`, `cursorEvents.ts`.

Build:

- `host.ts` defines `EngineHost { invoke, listen }`, defaulting to
  `@tauri-apps/api`. Engine modules take it as a parameter, so the same code
  can later run behind a different transport.
- `createProviderIntake({ host?, codex: () => CodexEventContext & {admitRuntimeEvent?, resolveRuntimeEpoch?}, claude: () => ClaudeEventContext, cursor: () => CursorEventContext })`
  returns `{ start(): Promise<void>; deliverClaude(event); deliverCursor(event); dispose() }`.
  Move the hook bodies into it unchanged:
  - the single subscription;
  - the Codex admission gate and its 512-entry early buffer with the overflow
    message;
  - `countProviderEvents`;
  - the subscribe-failure errors.
- Add a passive tap. When an event envelope carries `journalEpoch` /
  `journalSeq` (`ProviderJournalPosition`, slice 1D), record the highest
  applied position per thread in memory and expose
  `appliedJournalPosition(threadId)`. Envelopes without the fields behave
  exactly as now.
- The three hooks become thin wrappers that build the intake once, pass context
  getters that read their refs, and keep **identical signatures and return
  values**. `useClaudeEvents` still returns the recovered-event router that
  `useThreadHealth` uses.

As built: every provider getter is optional and an intake subscribes only to
the providers it was given. Each hook builds its own single-provider intake, so
the three subscriptions keep attaching and detaching with their own hook, as
before. `start()` after `dispose()` subscribes again, which covers StrictMode
remounts. `EngineHost.listen` hands handlers the payload only. The routers
still call `invoke` themselves, so `host.invoke` has no caller yet. The hooks do
not expose `appliedJournalPosition`, so 2C also needs `useClaudeEvents` and
`useCursorEvents` (or the `App.tsx` owner of its wave) to hand the intakes to
`useThreadHealth`. `countProviderEvents` still comes from
`performanceOverlay.ts`, which imports React for its overlay hook, so the
intake has no direct React import but React is in its module graph until that
counter moves out.

Acceptance:

- `App.tsx` and `useThreadHealth` compile unchanged.
- `providerIntake.ts` has no React import.
- Codex, Claude and Cursor turns stream, approve, stop and complete exactly as
  before in a dev build.
- Early-event deferral still works across a Codex runtime restart.

#### Slice 1D: native provider-event journal

Owns:

- new `src-tauri/src/provider_journal.rs`
- new `src/lib/engine/providerJournal.ts`
- small hunks in `src-tauri/src/lib.rs`: the `mod` line, managed state,
  `emit_claude_event` (`:6728`), the Claude batch flush (`claude-events`, about
  `:7577`) and `invoke_handler` registration
- small hunks in `src-tauri/src/cursor.rs`: the `emit` path for `cursor-event` /
  `cursor-events` (about `:1478`, `:1590`). As built, every Cursor emit goes
  through one base `CursorEmit` closure in `spawn_cursor_process_remote`
  (about `:1458`), so the journal hooks there, under `with_cursor_start_id`:
  the recorded payload includes `startRequestId`.

Build:

- A per-thread, in-memory ring of the exact payloads Rust emits for Claude and
  Cursor.
- Each entry gets `journalEpoch` (UUID per ring creation in this process) and
  `journalSeq` (gap-free from 1). The same two fields are added to the emitted
  envelope (top level for `claude-event`, per entry for batches).
- Bounds: for example 4,096 entries or 8 MiB per thread and 64 MiB total. The
  least recently appended settled threads are evicted first. As built: the
  oldest entries of a thread go first at the per-thread bound; at the global
  bound (64 MiB, 256 rings) whole rings go, settled before active, least
  recently appended first. An evicted thread's next ring starts a new epoch.
- Commands:
  - `provider_journal_read { threadId, after?: {epoch, seq}, limit }` returns
    `{ epoch, firstSeq, lastSeq, entries, truncated }`. As built, each entry is
    `{ seq, event, payload }`, with `payload` the exact emitted JSON text
    (`providerJournal.ts` parses it), and the command returns `null` for a
    thread with no ring.
  - `provider_journal_position { threadId }`. As built it returns
    `{ epoch, firstSeq, lastSeq, settled }` or `null`.
- `providerJournal.ts` wraps both commands and resolves to `null` when they are
  missing, so it is safe to merge in any order with 1C.
- Codex is out of scope. App Server is the durable source for Codex history,
  and `server_requests` already keeps request identities.

Acceptance:

- Builds (`cargo check`).
- Emitted payloads are unchanged apart from the two added fields, which no TS
  router reads.
- Memory stays within the bounds under a long streaming turn.
- Reading after a position returns exactly the later entries in order, or
  `truncated: true`.
- Secret question answers never enter the journal. Only provider-to-app
  messages are recorded, never app-to-provider responses.

The likely conflict is the `invoke_handler` list in `lib.rs`, shared with the
agent app tools branch. It is a one-line merge.

### Wave 2: adopt in the main webview (sequential `App.tsx` ownership)

1. **2A Registry adoption.** Owns `App.tsx` and the registry-related getters in
   `HostSources`. Swap each `usePersistedState` / ref holder for
   `useThreadRegistry`, **one key at a time and atomically**, so no key ever has
   two writers. `threads` / `activeThread` stay UI state, derived from registry
   rows.
2. **2B Engine ports and command router.** Owns `App.tsx` after 2A, plus new
   `src/lib/engine/rendererPorts.ts`.
   - Move the adapter block `App.tsx:9578-9925` (`sources`, `stop`, `rows`,
     the extended host actions, the runner getter) into
     `createRendererPorts(live)`.
   - Build it always, not only while hosting.
   - Register `EngineCommandHandlers` from it. Move `respondToApproval` and
     `answerQuestions` into `approval.answer` and `question.answer` handlers.
   - The remote host and the agent app tools (`src/lib/appTools/`) call
     `engine.command` / `engine.subscribe` instead of App closures.
3. **2C Reload recovery.** Owns `localTranscriptPersistence.ts`,
   `useThreadHealth.ts`, `providerIntake.ts`.
   - Persist `appliedJournalPosition` with each Claude and Cursor transcript
     write.
   - On remount, for threads with an active native turn, replay journal entries
     after the persisted position through `deliverClaude` / `deliverCursor`,
     and re-enqueue still-pending approvals.
   - Add `codex_pending_server_requests` so Codex approvals pending in Rust's
     `server_requests` reappear after a reload.
4. **2D Turn-completion effects.** Owns the `onTurnCompleted` bodies and new
   `src/lib/engine/turnEffects.ts`. Move the engine-side effects (checkpoint
   finalize, auto-archive, usage and cost, preview update, transcript flush)
   behind `turn.completed`. OS notifications, status text and diff refresh
   stay in the UI.

### Wave 3: hooks to services (parallel, one hook per slice)

Convert each orchestrator hook to a factory with explicit ports. The hook stays
as a wrapper until wave 4.

- `useTurnRunner` becomes `createTurnRunner(ports)`. Split `TurnRunnerContext`
  into an **engine config snapshot** (settings, runtime and provider statuses,
  model catalogs, skills) and **UI callbacks** (status text, modals,
  first-prompt UI).
- `useChildAgents` becomes `createChildAgentOrchestrator(ports)`.
- `useScheduler` and `useWorkflowEngine` become services. Their clocks are
  driven by Rust ticks rather than `setInterval`, so hidden-page throttling
  cannot stall them.
- Children, schedules and workflows start turns through one engine turn
  starter instead of calling providers directly.

### Wave 4: move the engine to its own webview

- Add an `engine.html` entry and `src/engine/main.ts` that boot storage
  hydration, the task store, registry, intake, services, remote host and
  transport.
- Add `src-tauri/src/engine_window.rs`, which creates the hidden `engine`
  window at startup. Use `theme_preview.rs`'s builder settings, minus
  incognito.
- Retarget `remote-host-request` (`window_is_host` becomes `engine`),
  `child-agent-request` and provider events to `emit_to("engine")`.
- Add `engine_command` / `engine_subscribe` relays with a lease generation.
  The UI runs on the replica store from 1A.
- **Single-intake rule:** exactly one realm routes provider events. The cutover
  is one switch.

### Wave 5: durability and new clients

- Persist registry and lifecycle streams natively.
- Generalize `remote_op_journal` to all origins.
- Move the registry into typed SQLite tables.
- Serve a browser client from Rust (`axum`, WebSocket, existing device identity
  and grants) speaking the projected engine protocol.

## Risks

- **Two writers during adoption.** App state, the registry store and remote
  commits can all write registry keys. Mitigation: per-key atomic swap in 2A;
  after the swap the registry is the only renderer-side writer, and remote
  adoption flows through it.
- **Singleton module state.** `claudeEvents.ts` maps, `cursorTurnOwnership`,
  `providerStopIntent`, `childAgentSessions` and the task store each assume one
  realm. Running intake in two webviews would double-apply events.
  Mitigation: the single-intake rule, and the wave 4 cutover moves all of
  them together.
- **Turns that bypass the runner.** Children, schedules and workflows start
  provider turns directly. Lifecycle events must therefore come from the store
  and intake (1A), never from command handlers.
- **Replay duplication.** Replaying journal entries into a transcript that
  already contains part of them would duplicate deltas. Mitigation: persist the
  applied journal position with each transcript write (2C) and replay strictly
  after it; on epoch mismatch, fall back to today's terminal-receipt recovery.
- **Hidden-webview throttling.** macOS is handled by `inactiveSchedulingPolicy`
  and the App Nap hold, which must be extended from hosting-only to the engine
  window. Windows needs WebView2 browser arguments
  (`--disable-background-timer-throttling`,
  `--disable-renderer-backgrounding`) and Rust-driven ticks. Prove both on real
  machines before wave 4.
- **Crash isolation on Windows.** Same-origin WebView2 webviews may share a
  renderer process. A separate data directory isolates processes, but also
  separates localStorage, so the engine must read through SQLite. That is
  already the source of truth.
- **Memory and startup.** An extra webview costs memory; measure on both
  platforms. Startup stays the same if the UI paints from cache and only sends
  wait for `engine.ready`.
- **Frame cost.** JSON diffing every token on full-fidelity streams would
  regress streaming performance. Use reference diffing (1A), and keep JSON
  diffing only for bounded remote windows.
- **Naming.** `src/lib/remote/host/engineOwners.ts` and `engineAdapters.ts`
  already use "engine" for native provider lifetimes. New code keeps its
  `Engine*` types in `src/lib/engine/`. Consider renaming the remote ones to
  "owner" when they move.
- **Scope creep in `EngineCommandMap`.** The remote protocol has about 100
  operations. Only move an op into the engine map when its implementation moves
  behind a handler, so the API never promises what no handler serves.
