# Client protocol spec (M0.4)

Source of truth: [`docs/rebuild/PLAN.md`](../rebuild/PLAN.md). Concepts: [`product.md`](product.md). States and
transitions: [`lifecycle.md`](lifecycle.md). Sub-agent **tool** surface: [`subagents.md`](subagents.md) (this
file only covers child-thread linkage and topics).

Everything below is written as TypeScript-like types for `packages/protocol` to express in Zod. Conventions:

- `?` = optional field. Unknown fields: receivers **ignore** them. Unknown enum values: clients render a
  generic fallback; the engine rejects them with `INVALID_PARAMS`.
- Tags: **[A1]** Alpha 1 · **[M4]** evidence layer · **[M5]** plans · **[M6]** remote. Methods tagged beyond A1
  exist in the schema from v1 and return `CAPABILITY_UNSUPPORTED` until built.
- Times are ISO-8601 UTC strings with milliseconds (`Iso`). Sizes are bytes. Hashes are lowercase hex.

---

## 1. Transport and endpoints

The engine listens on **`127.0.0.1:<port>` only** (random free port, written to `engine.json`). It never
binds another interface. Remote reach (M6) goes through Tailscale Serve or SSH `-L`, which terminate on
loopback.

| Path | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | none | `{app:"mythra-engine", version, protocols:[N-1,N], instanceId, pid, state}` — `state` is the engine lifecycle state. No user data. |
| `POST /auth/ticket` | `Authorization: Bearer <bootstrapSecret>` | Returns `{ticket, expiresAt}`: single use, 60 s. Called by the shell only. |
| `GET /admin/status` | bootstrap secret | `{state, activeWork, openRequests}`: the lifecycle state, how many turns, checks and Run sessions are running, and how many questions and approvals running turns wait on. The shell's tray Quit asks before it offers to wait or stop. |
| `POST /admin/drain` | bootstrap secret | `{mode:"wait"\|"stop"}` → `202 {state}`. Used by the shell and the updater. A second call can upgrade `wait` to `stop`. |
| `GET /ws` | ticket or device token in `hello` | The protocol in this document. |
| `GET /app/*` | none (static) | The web UI build, for the phone/other-machine view. |
| `/mcp` | per-run token | Agent tools. Not a client protocol; see `subagents.md` and PLAN "Agent tools". |

**`engine.json`** (`~/.mythra/code/engine.json`, readable only by the user):

```ts
interface EngineJson {
  pid: number; processStartedAt: Iso; exePath: string; // for PID verification, never kill by name
  port: number; version: string; protocols: number[]; instanceId: string; // new per engine start
  bootstrapSecret: string; // 32 random bytes, base64url; the shell keeps it; never sent to a webview
}
```

### 1.1 Host and Origin rules (every HTTP request and the WS upgrade)

| Header | Rule | On failure |
| --- | --- | --- |
| `Host` | Hostname is exactly `127.0.0.1`, `[::1]` or `localhost` (any port), **or** exactly a hostname registered in `settings.remote.hosts` [M6]. No suffix or wildcard match. | `421`, connection closed |
| `Origin` absent | Allowed (non-browser clients); token/ticket still required. | — |
| `Origin` present | Exact string match against: `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`, `http://127.0.0.1:<port>`, `http://localhost:<port>`, origins in `settings.remote.origins` [M6], and `http://localhost:5173` **in dev builds only**. | `403` before upgrade |

Webviews never see `bootstrapSecret`. The shell exchanges it for a ticket (`POST /auth/ticket`) and passes the
ticket to the webview via a Tauri command. A reconnecting webview asks the shell for a fresh ticket.

The shell's own contract with its webview (Tauri commands such as `engine_connection` and
`shell_take_navigation`, which hands out what a clicked notification is about, and events such as
`mythra:navigate`, which says there is one) is in `packages/protocol/src/shell.ts`. It is not part of this
protocol and never bumps its version. The shell itself is a client too: it holds one `desktop` connection
subscribed to `desk` and `settings` for the tray count and notifications.

### 1.2 Framing

- One JSON-RPC 2.0 object per WebSocket **text** frame. No batches.
- Max inbound frame 8 MiB + 64 KiB, so 6 MiB of base64 payload plus its envelope fits (voice audio and image attachments are the only large inbound payloads); max
  outbound frame 4 MiB (see §3.3).
- Client → engine: requests (`id` required). Engine → client: responses and notifications (no `id`).
- The first client message must be `hello`, within 5 s of upgrade; anything else → error `HELLO_REQUIRED` and
  close `4002`.

WebSocket close codes:

| Code | Meaning |
| --- | --- |
| 4001 | Authentication failed or ticket expired/reused |
| 4002 | No `hello` in time / message before `hello` |
| 4003 | No common protocol version |
| 4008 | Slow consumer: outbound buffer over 16 MiB |
| 4009 | Engine draining or stopping (reconnect after `/health` says `ready`) |
| 4010 | Device revoked [M6] |

---

## 2. Hello and versioning

`PROTOCOL_VERSION` is an integer `N`. The engine speaks **N and N−1**. Additive changes (new optional fields,
new methods, new topics, new delta entity types, new enum members) do **not** bump N. Removing or changing
the meaning of anything does. `packages/protocol` keeps `downgrade/N-1.ts` plus wire fixtures for both
versions; a test round-trips every fixture through both.

```ts
// method: "hello"
interface HelloParams {
  protocols: number[];                       // versions the client can speak, e.g. [3, 2]
  client: { kind: "desktop" | "web" | "phone" | "test"; version: string; instanceId: string /* uuid per tab/window */ };
  auth: { kind: "ticket"; ticket: string } | { kind: "device"; token: string } /* [M6] */;
}
interface HelloResult {
  protocol: number;                          // max(common(client.protocols, [N-1, N]))
  engine: { version: string; instanceId: string; hostId: HostId; hostName: string; platform: "win32" | "darwin";
            doNotTrack?: boolean };          // DO_NOT_TRACK is set where it runs: no usage counts (decisions/0023)
  principal: Principal;
  capabilities: EngineCapability[];          // features this engine build implements
  limits: { maxInboundFrame: number; maxSubscriptions: number /* 64 */; maxOutboundBuffer: number };
  serverTime: Iso;
}
type Principal = {
  id: string /* "local:<hostId>" | "device:<deviceId>" | "agent:<threadId>" */;
  kind: "local" | "device" | "agent";
  scopes: Scope[];
  agent?: { threadId: ThreadId; turnId: TurnId };   // set for kind "agent" only
};
type Scope = "view" | "answer" | "stop" | "send" | "host";  // local principal has all five
type EngineCapability =
  | "subagents" | "runSessions" | "runFind" | "terminal" | "voice" | "usage" | "spendingLimits" | "relay"
  | "usageHistory"                            // usage.history and usageHistoryStatus (§5.9, decisions/0012)
  | "handoff" | "checks" | "tryAnother" | "reproChecks" | "plans" | "pairing"
  | "criteria"                                // criteria.*, and the task topic's criteria and verdicts (§5.4)
  | "staleness"                               // freshness on verdicts, check runs and Receipts, pushed as files change (§5.4)
  | "secondOpinion"                           // review.*, and the task topic's reviews (§5.4b)
  | "findings"                                // findings.*, attempt.requestChanges, attempt.changesPreview, attempt.totals (§5.4a)
  | "land"                                    // land.preview, land.start, land.refresh and land.putBack (§6 "Land")
  | "undo"                                    // turn.undo, turn.redo and undo.preview (§6 "Undo this turn")
  | "visuals"                                 // visual and image items, and blob.read (§5.5a)
  | "chats"                                   // chat.create and the chats project (§5.3a)
  | "cleanup"                                 // cleanup.preview and cleanup.remove (§5.3b)
  | "fileMentions"                            // files.search: the files a message can mention (§5.5b)
  | "fileLinks"                               // files.locate and host.reveal: files as links to their folder (§5.5d)
  | "messageSearch"                           // messages.search: finds words in what was said (§5.5e)
  | "accounts"                                // accounts.* and thread.continueOnAccount (§5.2, M3.38)
  | "disk"                                    // the disk topic, disk.measure, disk.clean and disk.preview (§5.10b, M4.6)
  | "feedback"                                // feedback on TurnInput and on drafts (§5.5c, decisions/0017)
  | "github"                                  // the github topic and github.* commands (§5.10c, decisions/0017)
  | "remotes"                                 // git.remote, git.push, project.clone, project.publish, github.repositories and land.mergePullRequest (§6 "Remotes")
  | "programUpdates";                         // the updates topic and updates.* (§5.10d)
```

`plans` covers `plan.*`, `Task.planItem` and Land's `tickPlan` (§5.12, §6 "Plans").

No common version → error `PROTOCOL_UNSUPPORTED` with `data.details = {supported:[N-1,N]}`, then close `4003`.
An older client shows "Update this device"; it never guesses.

Scopes (M6 device tokens are granted a subset; elevated methods re-confirm on the host): `view` = queries and
subscriptions; `answer` = `request.answer`; `stop` = `turn.stop`, `child.cancel`, `runSession.stop`; `send` =
`turn.*` (but `turn.undo` and `turn.redo`, which rewrite files on the host), `queue.*`, `draft.set`,
`voice.transcribe`; `host` = everything else (credentials, Keep/Land, Undo, settings, projects, checks,
terminal, host actions). `host` is never granted to a device.

---

## 3. Subscriptions

### 3.1 Model

```ts
// method: "sub.open"   (query; scope view)
interface SubOpenParams { topic: TopicRef; since?: Watermark }
interface SubOpenResult {
  subId: string;
  mode: "snapshot" | "catchUp";
  snapshot?: TopicSnapshot;      // mode = snapshot
  deltas?: DeltaBatch[];         // mode = catchUp: retained batches after `since`, in order
  watermark: Watermark;          // position after the snapshot / last catch-up batch
}
// method: "sub.close"  params {subId} → {}
type Watermark = string;        // opaque: "<instanceId>.<changeSeq>"
```

- **Snapshot + watermark** are read in the **same read transaction**. Every committed command writes ordered
  change records with a global `changeSeq`; the watermark is the last `changeSeq` included.
- Deltas are published **only after commit**, in `changeSeq` order, filtered per topic on the engine.
- **Catch-up:** if `since` has the current `instanceId` and every change after it is still in the in-memory
  ring (last 10,000 changes or 5 minutes), the engine returns `catchUp`. Otherwise it returns a fresh
  `snapshot`. A different `instanceId` (engine restarted) always means a snapshot.
- Streaming text is committed and published in batches about every **50 ms** per thread, and flushed
  immediately before any request, turn status change or terminal event.

### 3.2 Notifications (engine → client)

```ts
// "sub.delta"
interface DeltaBatch { subId: string; n: number /* 1,2,3… per subscription; a gap means resubscribe */; watermark: Watermark; ops: DeltaOp[] }
// "sub.resnapshot"
interface Resnapshot { subId: string; reason: "overflow" | "scopeChanged" | "engineRestart" | "schemaChanged"; snapshot: TopicSnapshot; watermark: Watermark }
// "sub.closed"
interface SubClosed { subId: string; reason: "notFound" | "forbidden" | "revoked" | "deleted" }
// "engine.notice"
interface EngineNotice { kind: "draining" | "stopping" | "diskFull" | "diskOk" | "updateReady"; message: string }
// "visual.check": draw this once more, out of sight, and answer with `visual.checked` (§5.5a). Sent only to
// connections that may `send`.
interface VisualCheckAsk { checkId: string; threadId: ThreadId; kind: VisualKind; title: string;
  content?: string; blob?: BlobRef /* one of the two, as in the item */; mode?: "light" | "dark" /* unset: the app's own */ }

type DeltaOp =
  | { op: "upsert"; ref: EntityRef; value: unknown /* the full entity, typed by ref.type */ }
  | { op: "remove"; ref: EntityRef }
  | { op: "text"; itemId: ItemId; field: "text"; append: string }           // streaming assistant/reasoning text
  | { op: "output"; outputId: OutputId; offset: number; data: string };     // UTF-8 text, decoded on the engine (no split code points)
interface EntityRef { type: EntityType; id: string }
type EntityType =
  | "engine" | "provider" | "project" | "checkDefinition" | "checkout" | "task" | "criterion" | "criterionEvaluation" | "finding"
  | "thread" | "turn" | "queueEntry" | "request" | "item" | "draft" | "receipt" | "checkRun" | "childTask"
  | "runConfig" | "runFind" | "runSession" | "terminal" | "deskEntry" | "finishedWork" | "usageSummary" | "budget" | "providerLimit"
  | "providerCredits" | "settings" | "relayStatus" | "usageHistoryStatus" | "diskUsage" | "githubStatus"
  | "programUpdates";
```

The client applies ops in order. `upsert` replaces the whole entity (entities are small; large content lives in
items, outputs and blobs).

### 3.3 Backpressure and size

- Each connection has an outbound buffer. If one subscription's pending deltas exceed 2 MiB, the engine drops
  them and sends one `sub.resnapshot{reason:"overflow"}` once the socket drains. If the whole connection exceeds
  16 MiB, it closes with `4008`.
- Snapshots stay under the 4 MiB frame by design: thread snapshots carry only the last 100 items,
  or fewer that fit in 1 MiB (`thread.items` pages the rest, to the same size), outputs only a 256 KiB tail (`output.read` pages the rest), and item text over
  64 KiB is cut to a head with a `BlobRef` for the rest. A snapshot that still exceeds 4 MiB is an engine bug
  (`INTERNAL`), not a chunking case.
- Max 64 open subscriptions per connection (`SUBSCRIPTION_LIMIT`).

### 3.4 Topics

```ts
type TopicRef =
  | { topic: "engine" }                              // [A1]
  | { topic: "providers" }                           // [A1]
  | { topic: "projects" }                            // [A1]
  | { topic: "project"; projectId: ProjectId }       // [A1]
  | { topic: "desk" }                                // [A1]
  | { topic: "task"; taskId: TaskId }                // [A1]
  | { topic: "thread"; threadId: ThreadId }          // [A1]
  | { topic: "output"; outputId: OutputId }          // [A1]
  | { topic: "usage" }                               // [A1]
  | { topic: "agents" }                              // [A1] M3.12
  | { topic: "settings" }                            // [A1]
  | { topic: "relay" }                               // [A1]
  | { topic: "disk" }                                // [M4.6]
  | { topic: "github" }                              // [A1] M7.8 F7
  | { topic: "updates" };                            // [A1] Settings › Updates
```

| Topic | Snapshot | Entity types in deltas |
| --- | --- | --- |
| `engine` | `{engine: EngineStatus}` | `engine` |
| `providers` | `{providers: ProviderInfo[]}` | `provider` |
| `projects` | `{projects: Project[]}` | `project` |
| `project` | `{project, checks: CheckDefinition[], checkouts: Checkout[], runConfig: RunConfig, runFind: RunFind \| null}` | `project`, `checkDefinition`, `checkout`, `runConfig`, `runFind` |
| `desk` | `{entries: DeskEntry[] /* all four buckets, ordered */, finished?: FinishedWork[] /* the last 50 that ended since the engine started, oldest first; absent from engines before the release candidate */}` | `deskEntry`, `finishedWork` |
| `task` | `{task, criteria: Criterion[] /* not removed, in the order pinned */, evaluations: CriterionEvaluation[] /* theirs: the newest 50 per attempt and criterion */, threads: Thread[], receipts: Receipt[] /* latest per thread */, checkRuns: CheckRun[] /* each thread's: running, the newest and the newest result of each check, and those the receipts list */, findings?: Finding[] /* every one on those threads, resolved ones too; absent before M4.5 */, reviewRuns?: ReviewRun[] /* the newest 10 per attempt, oldest first; absent before M4.7 */}` (§5.4, §5.4a, §5.4b) | `task`, `criterion`, `criterionEvaluation`, `thread`, `receipt`, `checkRun`, `finding`, `reviewRun` |
| `thread` | `ThreadSnapshot` (below) | `thread`, `turn`, `queueEntry`, `request`, `item`, `draft`, `receipt`, `checkRun`, `childTask`, `followUp`, `threadLaunch`, `runSession`, `terminal`, `checkout` + `text` ops |
| `output` | `{output: OutputInfo, tail: string, tailOffset: number}` (last 256 KiB) | `output` ops; `upsert` of `runSession`/`terminal`/`checkRun` when the source ends |
| `usage` | `{summary: UsageSummary, budgets: Budget[], limits: ProviderLimit[], credits?: ProviderCredits[] /* M3.34 */, history?: UsageHistoryStatus /* M3.35 */}` | `usageSummary`, `budget`, `providerLimit`, `providerCredits`, `usageHistoryStatus` |
| `agents` | `{children: ChildTask[], threads: Thread[]}`: every non-terminal child task across all threads, plus the finished ones from a busy parent's latest launching turn, and their parent and child threads (the Agents panel, M3.12). A task whose threads it doesn't hear yet resnapshots it (`scopeChanged`) | `childTask`, `thread` |
| `settings` | `{settings: Settings}` | `settings` |
| `relay` | `{status: RelayStatus}` | `relayStatus` |
| `disk` | `{usage: DiskUsage}`: the last sizes at once; opening it measures what changed since, and the answers follow as deltas (§5.10b) | `diskUsage` |
| `github` | `{status: GitHubStatus}`; opening it checks, at most every 10 minutes, that GitHub still takes the sign-in (§5.10c) | `githubStatus` |
| `updates` | `{updates: ProgramUpdates}`: what's known at once; opening it looks at the installed programs, and asks for their newest versions at most once an hour (§5.10d) | `programUpdates` |

```ts
interface ThreadSnapshot {
  thread: Thread;
  turns: Turn[];                       // non-terminal turns + last 20 terminal + those of `items` (newest first, to 1 MiB)
  queue: QueueEntry[];                 // ordered
  requests: Request[];                 // state open | claimed
  items: Item[];                       // last 100 by seq, to 1 MiB
  itemsHasMore: boolean;
  draft: Draft | null;
  checkout: Checkout | null;
  latestReceipt: Receipt | null;
  checkRuns: CheckRun[];               // for latestReceipt + running. A base run it names may be another attempt's
  children: ChildTask[];               // children launched from this thread (linkage below)
  parent: ChildTask | null;            // set when this thread is a child
  followUps: FollowUp[];               // owned or watched by this thread: open + last 20 ended (§5.7a)
  launches: ThreadLaunch[];            // top-level threads this thread launched
  launchedBy: ThreadLaunch | null;     // set when an agent launched this thread
  runSessions: RunSession[];           // for this thread's checkout, active + last ended
  terminals: TerminalSession[];        // open ones for this thread
}
```

---

## 4. Commands and queries

### 4.1 Envelope

Every command is a JSON-RPC request whose `params` are:

```ts
interface CommandParams<A> {
  cmd: { id: Uuid /* client-generated, v4 or v7 */; expectRev?: number /* revision of the command's target aggregate */ };
  args: A;
}
interface CommandResult<R> {
  commandId: Uuid;
  duplicate: boolean;        // true = this is the stored receipt of an earlier identical command
  appliedAt: Iso;
  watermark: Watermark;      // changes from this command are visible at/after this watermark
  revs: Record<string /* "type:id" */, number>;  // new revisions of aggregates it changed
  result: R;
}
```

**Idempotency.** The engine stores a **command receipt** keyed by `(principal.id, cmd.id)` with
`payloadHash = sha256(canonicalJson({method, args, expectRev}))` in the same transaction as the domain change.

| Situation | Response |
| --- | --- |
| New `cmd.id` | Execute; store receipt (applied **or** domain-rejected outcome). |
| Same `cmd.id`, same `payloadHash` | Return stored outcome, `duplicate: true`. No re-execution. |
| Same `cmd.id`, same `payloadHash`, first attempt **still running** | Join it: wait for the first attempt and return its outcome (result with `duplicate: true`, or the same error). No re-execution. |
| Same `cmd.id`, different `payloadHash` (stored or still running) | Error `COMMAND_ID_REUSED`. |
| Failure before a decision (auth, parse, schema, `ENGINE_DRAINING`, `DISK_FULL`, `INTERNAL` before commit) | Error; **no** receipt stored; safe to retry with the same `cmd.id`. |

Receipts are kept 7 days. Identity comes from the connection's principal, never from `args`.

**In flight.** A resend after a lost response can arrive before the first attempt has stored its
receipt, for example while a `prepare` step waits on an upstream (`voice.transcribe`,
`relay.syncNow`, `checks.run`) or a handler writes a blob. The bus joins such a resend to the first
attempt (`packages/core/src/engine/inflight.ts`), for every command in one place, so no handler
needs its own guard. The join is in memory and lasts until the first attempt settles; after that
the receipt answers. If the engine dies mid-command there is neither a join nor a receipt, so a
resend after a restart runs the command again.

**What a result may hold.** The receipt stores the command's `result` (or its refusal, with
`retryable`) and replays it to every duplicate for 7 days. So:

- A result **never carries a secret** (an API key, a token, a ticket, a credential). A command that
  takes one, like `voice.setKey`, returns `{}`; receipts store only the payload's hash, never `args`.
  A secret the client must read back comes through a query or the HTTP ticket path, never a command.
- A result **stays small**. Large output goes to a blob or an output file by digest, and the result
  carries the reference (`blob.put` returns the blob's ref, not its bytes).
- What the user produced is fine to keep. A transcript is the user's own words, about to go into a
  draft, so `voice.transcribe` keeps `{text}` in its receipt and a duplicate gets the same text
  instead of a second paid transcription.

A joined duplicate gets the first attempt's live result, which never outlives the flight, but it
returns exactly what the receipt stores, so the same rules cover both.

**Expected revision.** Every aggregate (`project`, `checkDefinition`, `checkout`, `task`, `criterion`,
`thread`, `queueEntry`, `request`, `settings`, `childTask`, `runSession`) has `rev: number`, incremented on each
committed change to its own fields (not on item text). The command table marks `expectRev` as **req**
(required), **opt** or **—**. Mismatch → `REVISION_CONFLICT` with `details: {current}`.

**Effects.** A command commits intent and returns; provider, Git and process I/O happen after commit and show
up through topics. A command result never waits for an agent.

**Retries.** Clients retry only: queries; commands that failed without a receipt; and commands re-sent with
the **same** `cmd.id` after a lost response. Never with a new `cmd.id` for the same intent.

**Stream commands.** `terminal.input` and `terminal.resize` use plain params (no `cmd`), no receipt, no
revision; ordered per connection; dropped silently if the terminal is gone.

**Queries** use plain params, are side-effect free, and are safe to retry.

### 4.2 Errors

```ts
interface RpcError { code: number; message: string; data: { code: ErrorCode; retryable: boolean; details?: unknown } }
```

| `code` | `data.code` | When |
| --- | --- | --- |
| -32700 | `PARSE_ERROR` | Not JSON |
| -32600 | `INVALID_REQUEST` | Not JSON-RPC 2.0 |
| -32601 | `METHOD_NOT_FOUND` | Unknown method |
| -32602 | `INVALID_PARAMS` | Schema validation failed (`details`: Zod issues) |
| -32603 | `INTERNAL` | Bug; retryable if no receipt |
| 1001 | `HELLO_REQUIRED` | Message before `hello` |
| 1002 | `UNAUTHENTICATED` | Bad/expired ticket or token |
| 1003 | `FORBIDDEN` | Principal lacks the scope |
| 1004 | `PROTOCOL_UNSUPPORTED` | No common version |
| 1005 | `SUBSCRIPTION_LIMIT` | >64 subscriptions |
| 1006 | `RATE_LIMITED` | >200 requests/s per connection |
| 2001 | `NOT_FOUND` | Entity id unknown on this host |
| 2002 | `REVISION_CONFLICT` | `expectRev` stale |
| 2003 | `COMMAND_ID_REUSED` | Same id, different payload |
| 2004 | `INVALID_STATE` | Transition not allowed (`details: {state}`) |
| 2005 | `CAPABILITY_UNSUPPORTED` | Provider or engine lacks the capability |
| 2006 | `TOO_LARGE` | Payload or result over limit |
| 3001 | `REQUEST_ALREADY_CLAIMED` | `details: {claimedBy, at, answerSummary}` |
| 3002 | `REQUEST_EXPIRED` | Turn ended or runtime generation changed |
| 3003 | `THREAD_BUSY` | e.g. Keep while a turn or check is running |
| 3004 | `LEASE_BUSY` | Checkout held by another writer group (`details: {holder}`) |
| 3005 | `CHECKOUT_QUARANTINED` | Owner unknown after engine death |
| 3006 | `STALE_EVIDENCE` | Keep on a stale receipt without `acceptStale`; a sign-off or override for files that have changed since [M4] |
| 3007 | `STALE_SOURCE` | Handoff or undo source changed since preview (`details: {reason: "ran" \| "files"}`) |
| 3008 | `PROJECT_UNTRUSTED` | Checks/Run/setup in an untrusted project |
| 3009 | `NOT_GIT` | Git-only action in a non-Git project |
| 3010 | `GIT_FAILED` | Git command failed (`details: {command, stderrTail, lock?, threadId?}`; `lock` is the Git lock file in the way, and with `threadId` what `git.removeLock` takes) |
| 4001 | `PROVIDER_UNAVAILABLE` | Not installed, too old, or crashed at startup |
| 4002 | `PROVIDER_AUTH` | Signed out |
| 4003 | `BILLING_AMBIGUOUS` | Subscription + overriding API key source; refused |
| 4004 | `SPENDING_LIMIT_REACHED` | Paid action blocked by a reached budget |
| 4005 | `VOICE_KEY_MISSING` | No voice key in the keychain |
| 4006 | `UPSTREAM_FAILED` | Voice/pricing upstream error (`retryable` set from HTTP status) |
| 5001 | `ENGINE_DRAINING` | No new dispatch; retryable after restart |
| 5002 | `DISK_FULL` | Writes refused; retryable |

### 4.3 Command list

`exp` = `expectRev` on the target (first id in args). `scope` per §2.

```ts
interface Commands {
  // ── Projects [A1] ───────────────────────────────────────────── target       exp   scope
  "project.add":        { args: { path: string; name?: string };                                       // —      —    host
                          result: { projectId: ProjectId; setup?: ProjectGitSetup /* a folder in no repository became one */;
                                    wholeRepository?: string /* the folder is inside this repository, which is the project */ } };
  "project.setUpGit":   { args: { projectId: ProjectId };                                              // —      —    host
                          result: { setup?: ProjectGitSetup } };  // the same for a project that's a plain folder, or a first commit in a repository without one; LEASE_BUSY while anything works there
  "project.commitChanges": { args: { projectId: ProjectId; branch: string; message: string };          // —      —    host
                          result: { commit: string; files: number; leftOut: LeftOutFile[]; leftOutCount: number } };
                          // everything uncommitted in the project folder, on `branch`, which must be checked out there (`headMoved`);
                          // `cantCommit` with nothing to commit or in the middle of a merge or rebase; LEASE_BUSY as above. Pushes nothing (GIT-046)
  "project.create":     { args: { parent: string; name: string; github?: { name: string } };           // —      —    host
                          result: { projectId: ProjectId; path: string; github?: ProjectGitHub } };  // new empty folder `name` in `parent` (absolute, existing), `git init` and an empty first commit (with the GitHub account's identity, kept in this repository only, when the user has none; without either there's no commit), then adopted; an existing target only when empty
                          // `github` also makes a private repository with Mythra's sign-in, as `origin`, and pushes that commit
                          // (decisions/0017). When any of it fails the project is still made. ProjectGitHub = { state: "created" | "notCreated" | "unsure";
                          // url: string | null; problem: string | null /* a sentence to show */ }; `unsure`: GitHub never answered (GIT-035);
                          // `created` with a problem: not connected, or nothing was pushed
  "project.clone":      { args: { parent: string; source: string /* owner/name on GitHub, or a URL */; name: string }; // — — host
                          result: { projectId: ProjectId; path: string; problem: string | null } };  // §6 "Remotes"
  "project.publish":    { args: { projectId: ProjectId; name: string; private: boolean };              // —      —    host
                          result: { github: ProjectGitHub } };                                        // §6 "Remotes"
  "git.push":           { args: { projectId: ProjectId; branch: string; commit: string; tip: string | null }; // — —  host
                          result: { state: "pushed" | "rejected" | "unknown" | "failed"; problem: string | null; signIn: boolean; trust?: true } };
  "project.update":     { args: { projectId: ProjectId; patch: Partial<Pick<Project,
                            "name" | "worktreeSetupCommand" | "defaultProvider" | "defaultModel">> };   // project opt  host
                          result: {} };
  "project.trust":      { args: { projectId: ProjectId; trusted: boolean }; result: {} };             // project req  host
  "project.remove":     { args: { projectId: ProjectId }; result: {} };                               // project req  host
  "project.restore":    { args: { projectId: ProjectId }; result: {} };                               // project req  host
  "project.relink":     { args: { projectId: ProjectId; path: string }; result: {} };                 // project req  host

  // ── Run config [A1] ──
  "runConfig.edit":     { args: { projectId: ProjectId; save?: (RunCommandDraft & { id?: RunCommandId /* absent: new, with a free name */ })[];
                                  remove?: RunCommandId[]; makeDefault?: string /* a command's name */ };
                          result: { config: RunConfig } };       // changes only the commands it names // project —    host
  "runConfig.find":     { args: { projectId: ProjectId; provider: ProviderId; model: string };        // project —    host
                          result: { runFindId: RunFindId } };
  "runConfig.dismissSuggestion": { args: { runFindId: RunFindId }; result: {} };                      // —      —    host

  // ── Checks [A1] ──
  "checks.save":        { args: { projectId: ProjectId; checkId?: CheckId; draft: CheckDraft;         // project/check req* host
                            threadId?: ThreadId; scripts?: "base" | "attempt" /* reproduction only, which needs threadId (§6) */ };
                          result: { checkId: CheckId; version: number } };   // saving = the user's approval; *req when checkId given
  "checks.reapprove":   { args: { checkId: CheckId }; result: { version: number } };                  // check   req  host
  "checks.setEnabled":  { args: { checkId: CheckId; enabled: boolean }; result: {} };                 // check   req  host
  "checks.remove":      { args: { checkId: CheckId }; result: {} };                                   // check   req  host
  "checks.run":         { args: { threadId: ThreadId; checkIds?: CheckId[] /* default: all approved candidate checks; name a reproduction */ };
                          result: { checkRunIds: CheckRunId[] } };                                     // thread  —    host
  "checks.cancel":      { args: { checkRunId: CheckRunId }; result: {} };                             // —       —    stop

  // ── Threads, tasks, drafts [A1] ──
  "thread.create":      { args: { projectId: ProjectId; binding: BindingInput;
                            checkout: { kind: "newWorktree"; baseRef?: string /* a local branch, or a commit; default: the current branch */ }
                                    | { kind: "projectFolder" } | { kind: "existing"; checkoutId: CheckoutId };
                            title?: string; message?: TurnInput };                                     // —      —    send
                          result: { taskId: TaskId; threadId: ThreadId; turnId: TurnId | null } };
                          // From a branch, the worktree starts at the newest commit it has here or on its remote (5 s, GIT-045), and
                          // the task keeps it (`Task.baseBranch`); a notice says when that isn't simply the local branch.
                          // newWorktree without baseRef, while HEAD has no commit: the project folder instead, and a notice says so.
                          // A baseRef that doesn't exist there either: INVALID_STATE `unborn`; with commits there, `noBase`
  "chat.create":        { args: { binding: BindingInput; title?: string; message?: TurnInput };       // —      —    send
                          result: { projectId: ProjectId; taskId: TaskId; threadId: ThreadId; turnId: TurnId | null } };
                          // a chat (§5.3a): a thread in the chats project, made on first use, in a new private folder
  "thread.update":      { args: { threadId: ThreadId; title?: string; binding?: Partial<BindingInput> }; // thread opt send
                          result: {} };                       // binding applies to the next send; queued entries keep theirs
                          // On the provider that has the conversation, binding.account can't change:
                          // INVALID_STATE {state:"hasSession"}; only thread.continueOnAccount moves it (M3.38).
                          // Another binding.provider leaves the conversation behind: its next turn starts fresh and
                          // says so (notice "freshStart"), so clients ask first (product.md §2.12). Back on the
                          // provider that has it, the thread goes on with it, on the account it's on
  // The user moves an idle thread to another sign-in of its provider (M3.38, decisions/0013); never
  // automatic. Its conversation goes along (Thread.carry), and with `continue` a turn asks the agent to
  // pick up where it stopped. INVALID_STATE when that account isn't signed in, a key pays for it, or it
  // is at its plan limit, or while a turn runs.
  "thread.continueOnAccount": { args: { threadId: ThreadId; accountId: AccountId; continue: boolean }; // thread req send
                          result: { turnId: TurnId | null } };
  "thread.archive":     { args: { threadId: ThreadId; archived: boolean; stopChildren?: boolean }; result: {} }; // thread req send; INVALID_STATE while descendants are active unless stopChildren, or while a terminal or Run would go on unseen (lifecycle.md §7)
  "thread.releaseHold": { args: { threadId: ThreadId }; result: {} };                                 // thread  req  send
  "thread.seen":        { args: { threadId: ThreadId }; result: {} };                                 // thread  req  send; the user looked at it: its `finished` entry leaves the Desk, its others are `seen`. No expectedRev
  "task.update":        { args: { taskId: TaskId; title?: string }; result: {} };                     // task    opt  send
  "task.archive":       { args: { taskId: TaskId; archived: boolean }; result: {} };                  // task    req  send
  "draft.set":          { args: { threadId: ThreadId; text: string; attachments: BlobRef[]; feedback?: FeedbackPassage[] }; result: { draftRev: number } }; // — — send (last writer wins)
  "blob.put":           { args: { name: string; mime: string; dataBase64: string /* ≤ 6 MiB decoded */ };    // —      —    send
                          result: { blob: BlobRef } };       // attachments (images); content-addressed. The bytes must be
                          // PNG, JPEG, GIF or WebP (never SVG; else INVALID_PARAMS; over the cap TOO_LARGE); `blob.mime` is
                          // what they are, whatever `mime` said. The same bytes always give the same blob, stored once.
                          // An upload nothing references (a draft, queue entry or turn) is collected after an hour.
  "visual.checked":     { args: { checkId: string; outcome: { pngBase64: string; facts: VisualCheckFacts } | { failed: string } };  // — — send
                          result: {} };                      // §5.5a. The first answer counts; the picture is stored nowhere

  // ── Turns and queue [A1] ──
  "turn.send":          { args: { threadId: ThreadId; input: TurnInput; binding?: Partial<BindingInput> }; // thread opt send
                          result: { turnId: TurnId } | { queueEntryId: QueueEntryId } };  // idle → turn; busy/held → queue
  "turn.steer":         { args: { threadId: ThreadId; turnId: TurnId; input: TurnInput }; result: {} }; // turn — send
  "turn.stop":          { args: { threadId: ThreadId; turnId?: TurnId /* default: active */ }; result: { latched: boolean } }; // — — stop
  "turn.resolve":       { args: { turnId: TurnId; decision: "retry" | "markDelivered" | "discard" };  // thread req  send
                          result: { newTurnId?: TurnId } };  // only for status "unresolved"
  "turn.undo":          { args: { threadId: ThreadId; turnId: TurnId; previewId: string };            // thread  req  host
                          result: { itemId: ItemId /* the undo notice */; files: number } };          // §6 "Undo this turn"
  "turn.redo":          { args: { threadId: ThreadId; itemId: ItemId /* the thread's last undo notice */ }; // thread req host
                          result: { itemId: ItemId /* the redo notice */; files: number } };
  "queue.edit":         { args: { queueEntryId: QueueEntryId; input: TurnInput }; result: {} };       // entry   req  send
  "queue.move":         { args: { queueEntryId: QueueEntryId; toIndex: number }; result: {} };        // entry   req  send
  "queue.remove":       { args: { queueEntryId: QueueEntryId }; result: {} };                         // entry   req  send
  "queue.release":      { args: { queueEntryId: QueueEntryId; rebind: true }; result: {} };           // entry   req  send
  "queue.steer":        { args: { queueEntryId: QueueEntryId };                                       // entry   req  send
                          result: { via: "steer" | "turn" | "held"; turnId?: TurnId } };
                          // "Send now" on a pending entry, claimed once (lifecycle.md Q13–Q17). A running turn on a provider
                          // with `capabilities.steer`: the entry is steered into it (`via: "steer"`; its state says how that
                          // went: `dispatched`, `pending` again if refused, `held`/`deliveryUnknown` if never confirmed).
                          // Nothing running: it dispatches now (`turn`) or revalidation holds it (`held`).
  "limits.allowOnce":   { args: { queueEntryId: QueueEntryId }; result: {} };                         // entry   req  host

  // ── Requests [A1] ──
  "request.answer":     { args: { requestId: RequestId; answer: RequestAnswer };                      // request req  answer
                          result: { state: "claimed" } };

  // ── Attempts [A1 unless tagged] ──
  "attempt.markReviewed": { args: { threadId: ThreadId; receiptId: ReceiptId }; result: {} };         // thread  req  host
  "attempt.keep":       { args: { threadId: ThreadId; receiptId: ReceiptId; message: string; acceptStale?: boolean /* [M4] */ };
                          result: { commit: string; branch: string } };                                // thread  req  host
  "attempt.finishKeep": { args: { threadId: ThreadId; itemId: ItemId /* the Keep's notice, with unfinishedKeep */ };  // —  none host
                          result: { left: number } };
                          // Git's index brought up to date with a kept commit where Keep couldn't (§6, PLATFORM-074)
  "attempt.discard":    { args: { threadId: ThreadId }; result: {} };                                 // thread  req  host
  "attempt.requestChanges": { args: { threadId: ThreadId; text: string; refs: ReviewRef[] };          // thread  req  send  [M4.5]
                          result: { turnId: TurnId } | { queueEntryId: QueueEntryId } };
                          // sends `text` as it is, once, and nothing else (§5.4a)
  "attempt.tryAnother": { args: { sourceThreadId: ThreadId; binding: BindingInput };                  // task    req  send  [M4]
                          result: { threadId: ThreadId; turnId: TurnId | null /* null: a spending limit holds it queued */ } };
  "handoff.start":      { args: { sourceThreadId: ThreadId; previewId: string; sourceTree: string | null; // thread  req  send
                            briefing: string /* edited text, ≤ 256 KiB */; target: BindingInput; checkout: "same" | "newWorktree" };
                          result: { threadId: ThreadId; turnId: TurnId | null /* null: a spending limit holds it queued */ } };
  "land.start":         { args: { threadId: ThreadId; mode: LandMode; target: string /* LandPreview.target */; previewId: string;
                            tickPlan?: boolean /* [M5] merge only: tick its plan item once it's in (§6 "Plans") */;
                            mine?: LandMine /* merge only; needed while LandPreview.mine.files has any */ };
                          result: { landId: string } };                                                // thread  req  host  [M4.8]
  "land.refresh":       { args: { threadId: ThreadId }; result: { state: LandState } };              // thread  opt  host  [M4.8]
                          // looks again at a Land's pull request; never pushes or opens one (§6 "Land")
  "land.mergePullRequest": { args: { threadId: ThreadId; method: MergeMethod; head: string /* PullRequestInfo.head */ };
                          result: { state: LandState; unknown: boolean /* no answer came: land.refresh finds out */ } }; // thread  req  host
  "land.putBack":       { args: { threadId: ThreadId; stash: string /* LandSetAside.stash */ };         // thread  opt  host
                          result: { marked: string[] /* files with both versions in them */ } };

  // ── Second opinions [M4.7] (§5.4b) ── review.start is refused for an `agent` principal, whatever its scopes (FORBIDDEN).
  "review.start":       { args: { threadId: ThreadId; receiptId: ReceiptId /* the attempt's newest */;  // —       none send
                            provider: ProviderId /* not the one that wrote the attempt */; model: string; effort?: string | null;
                            account?: AccountId /* default: the provider's */; billing: AuthSource["billing"] /* who the user was told pays */ };
                          result: { reviewRunId: ReviewRunId } };
  "review.cancel":      { args: { reviewRunId: ReviewRunId }; result: {} };                           // —       none stop

  // ── Criteria [M4.1] (§5.4) ── Refused for an `agent` principal, whatever its scopes (FORBIDDEN).
  "criteria.pin":       { args: { taskId: TaskId; kind: CriterionKind; text: string /* ≤ 4000 */; sourceItemId?: ItemId; checkId?: CheckId };
                          result: { criterionId: CriterionId } };                                      // task    req  send
                          // a `command` links a check or makes one; making one needs scope host and a trusted project
  "criteria.edit":      { args: { criterionId: CriterionId; text: string; checkId?: CheckId | null }; result: { version: number } }; // criterion req send
                          // a new version, unless nothing changed; `checkId: null` finds or makes the check for `text`
  "criteria.remove":    { args: { criterionId: CriterionId }; result: {} };                           // criterion req send
  "criteria.signOff":   { args: { criterionId: CriterionId; threadId: ThreadId; tree: string; note?: string };
                          result: { evaluationId: EvaluationId } };                                    // criterion req host
                          // statement and manual only; `tree` is the one the user looked at (checkout.liveTree)
  "criteria.override":  { args: { criterionId: CriterionId; threadId: ThreadId; tree: string; reason: string };
                          result: { evaluationId: EvaluationId } };                                    // criterion req host
                          // a command whose verdict is `failed` and current; never counts as met
  "criteria.revoke":    { args: { evaluationId: EvaluationId }; result: {} };                         // criterion req host
                          // takes back a sign-off or an override; pass the criterion's revision as expectRev

  // ── Findings [M4.5] (§5.4a) ── Refused for an `agent` principal, whatever its scopes (FORBIDDEN).
  "findings.add":       { args: { threadId: ThreadId; receiptId: ReceiptId /* whose diff the user looked at */; path: string;
                            side: "new" | "old"; startLine: number; endLine: number;
                            severity: FindingSeverity; body: string /* ≤ 4000 */ };
                          result: { findingId: FindingId } };                                          // —      none send
  "findings.resolve":   { args: { findingId: FindingId }; result: {} };                               // —      none send
  "findings.reopen":    { args: { findingId: FindingId }; result: {} };                               // —      none send

  // ── Plans [M5] (§5.12, §6 "Plans") ──
  "plan.dispatch":      { args: { projectId: ProjectId; path: string; binding: BindingInput;          // —      none send
                            items: { key: string; digest: string }[] /* 1–10, as the board showed them */;
                            note?: string /* ≤ 8000 characters, added to every item's message */ };
                          result: { started: { key: string; taskId: TaskId; threadId: ThreadId; turnId: TurnId | null }[];
                            refused: PlanRefusal[] } };       // turnId null: a spending limit holds it queued
  "plan.tick":          { args: { taskId: TaskId; previewId: string; accept?: boolean;                // —      none host
                            item?: string /* the user's pick from PlanTickPreview.choices */ };
                          result: { commit: string | null /* null: it was ticked already */ } };
  "plan.leaveOpen":     { args: { taskId: TaskId }; result: {} };                                     // —      none host

  // ── Checkouts [A1] ──
  "checkout.remove":    { args: { checkoutId: CheckoutId; discardUncommitted: boolean };              // checkout req host
                          result: { freedBytes: number; branch?: { name: string; deleted: boolean; keptReason?: string } } };
                          // refuses live turns, Run and terminals; refuses uncommitted work unless discardUncommitted
  "git.removeLock":     { args: { threadId: ThreadId; lock: string /* as the error or record named it */ };  // —   none host
                          result: { removed: boolean /* false: it had gone by itself */ } };
                          // only an index.lock of the thread's repository; INVALID_STATE while a Git command may hold it (PLATFORM-063)
  "checkout.resolveQuarantine": { args: { checkoutId: CheckoutId; action: "recheck" | "terminate" };  // checkout req host
                          result: { state: "free" | "quarantined" } };

  // ── Bulk cleanup [A1] (§5.3b) ──
  "cleanup.remove":     { args: { targets: CleanupTarget[] /* 1–1000; revs per target */ };          // —      none host
                          result: CleanupResult };
                          // every target is removed or listed in notRemoved with why; nothing is stopped

  // ── Disk use [M4.6] (§5.10b) ──
  // Signing in to GitHub (§5.10c). How it goes arrives on the github topic.
  "github.signIn":       { args: {}; result: {} };                                                   // —      none host
  "github.cancelSignIn": { args: {}; result: {} };                                                   // —      none host
  "github.signOut":      { args: {}; result: {} };                                                   // —      none host
  "github.cancelClone":  { args: {}; result: {} };                                                   // —      none host
  // Updating the providers' programs (§5.10d). How it goes arrives on the updates topic.
  "updates.check":       { args: {}; result: {} };                                                   // —      none host
  "updates.run":         { args: { provider: ProviderId; whileRunning?: boolean }; result: {} };     // —      none host
  "disk.measure":       { args: {}; result: {} };                                                    // —      none host  (every folder again, in the background)
  "disk.clean":         { args: { worktrees: { checkoutId: CheckoutId; rev: number }[] /* 1–500 */ }; // —     none host
                          result: { inventory: LandInventory; freedBytes: number } };
                          // Land's cleanup rules: nothing forced, nothing stopped; each stays or goes on its own

  // ── Children (linkage; tools in subagents.md) [A1] ──
  "child.cancel":       { args: { childTaskId: ChildTaskId }; result: {} };                           // child   opt  stop  (cancels the subtree; subagents.md §5.3)
  "followUp.cancel":    { args: { followUpId: FollowUpId }; result: {} };                             // followUp opt stop  (followups.md §4, FU6)

  // ── Run sessions [A1] ──
  "runSession.start":   { args: { threadId: ThreadId; commandId?: RunCommandId /* default: the first */ }; result: { runSessionId: RunSessionId; outputId: OutputId } }; // — — host
  "runSession.stop":    { args: { runSessionId: RunSessionId }; result: {} };                         // session opt  stop
  "runSession.restart": { args: { runSessionId: RunSessionId; commandId?: RunCommandId /* in its place */ }; result: { runSessionId: RunSessionId; outputId: OutputId } }; // session req host

  // ── Terminal [A1] ──
  "terminal.open":      { args: { threadId: ThreadId; cols: number; rows: number }; result: { terminalId: TerminalId; outputId: OutputId } }; // — — host
  "terminal.close":     { args: { terminalId: TerminalId }; result: {} };                             // —      —    host
  // stream commands (no cmd envelope): "terminal.input" {terminalId, data: string}; "terminal.resize" {terminalId, cols, rows}

  // ── Voice [A1] ──
  "voice.transcribe":   { args: { audioBase64: string /* ≤ 6 MiB decoded */; mime: "audio/webm" | "audio/ogg" | "audio/wav" | "audio/mp4"; durationMs: number; language?: string };
                          result: { text: string } };                                                  // —      —    send
  "voice.setKey":       { args: { provider: "openai" | "openrouter"; key: string }; result: {} };     // —      —    host
  "voice.clearKey":     { args: {}; result: {} };                                                     // —      —    host

  // ── Usage and limits [A1] ──
  "limits.set":         { args: { budgets: BudgetInput[] }; result: {} };                             // settings req host
  // Asks each ready provider with capabilities.credits for the credits left on its key, now (M3.34).
  // The answers arrive as providerCredits on the usage topic; the reply waits for none.
  "usage.refreshCredits": { args: {}; result: {} };                                                   // —      —    host
  // Asks each plan Mythra is on for its limits, unless it answered in the last minute (M3.37). The
  // answers arrive as providerLimit on the usage topic; the reply waits for none.
  "usage.refreshLimits": { args: {}; result: {} };                                                    // —      —    host

  // ── Settings, providers, relay, engine [A1] ──
  "settings.update":    { args: { patch: SettingsPatch }; result: {} };                               // settings req host
  "providers.refresh":  { args: { provider?: ProviderId }; result: {} };                              // —      —    host
  // For a provider whose ProviderInfo.apiKey is set: saves (or removes) its key in the OS keychain,
  // then re-detects it. The key is never echoed, logged, or put in a receipt or an event. Claude's
  // and Codex's keys have an entry each; OpenRouter's is the dictation key.
  "providers.setKey":   { args: { provider: ProviderId; key: string }; result: {} };                  // —      —    host
  "providers.clearKey": { args: { provider: ProviderId }; result: {} };                               // —      —    host
  // Accounts (M3.38, decisions/0013): extra sign-ins of a provider whose ProviderInfo.accounts is set.
  // The user's own ("main") is always there: it can be renamed and made the default, never removed.
  // settings.providers.<id>.accounts, mainAccountName and defaultAccount change only through these.
  "accounts.add":       { args: { provider: ProviderId; name: string /* 1–40 */ }; result: { accountId: AccountId } }; // settings req host
  "accounts.rename":    { args: { provider: ProviderId; accountId: AccountId; name: string }; result: {} };  // settings req host
  "accounts.setDefault": { args: { provider: ProviderId; accountId: AccountId }; result: {} };             // settings req host
  "accounts.remove":    { args: { provider: ProviderId; accountId: AccountId }; result: {} };             // settings req host
                          // deletes the account's folder and nothing it links to; INVALID_STATE {state:"busy"} while a turn runs on it
  // The provider's own subscription sign-in (never an API-key login), for the user's own ("main") or an
  // extra account, where Capabilities.signIn is set. It answers at once; how it goes is in
  // ProviderInfo.signIns. One waits per provider: a new one ends the one before. INVALID_STATE
  // {state:"checking"} while the last one is still being checked. Mythra never sees a password.
  "accounts.signIn":    { args: { provider: ProviderId; accountId: AccountId; cols: number; rows: number };     // —      —    host
                          result: { signInId: TerminalId } };
  // Ends one that waits, which leaves the sign-in there was, or puts away one that failed. No effect on
  // one that's being checked, is done, or is gone.
  "accounts.cancelSignIn": { args: { signInId: TerminalId }; result: {} };                            // —      —    host
  "relay.syncNow":      { args: {}; result: { exitCode: number; report: string } };                   // —      —    host
  "relay.dismissHint":  { args: {}; result: {} };                                                     // settings opt host

  // ── Project instructions, agent config, presets [A1] (M3.17, M3.18; decisions/0004) ──
  // Files carry their own revision (sha256 of the bytes), passed in args, not cmd.expectRev; a
  // mismatch is REVISION_CONFLICT with no details. A patch that leaves a section invalid is
  // INVALID_PARAMS; a project file written by a newer Mythra is INVALID_STATE {state:"newerVersion"}.
  // instructions.write takes only the instruction file names, inside the project. A file that is a link
  // to one outside it is read-only: write and link refuse it with INVALID_PARAMS.
  "instructions.write": { args: { projectId: ProjectId; relPath: string; text: string /* ≤ 1 MiB */; expectedRevision: string | null };
                          result: { path: string; revision: string } };                               // —      —    host
  "instructions.link":  { args: { projectId: ProjectId; dir: string; expected: { agents: string | null; claude: string | null };
                                  resolution?: "useAgents" | "useClaude" | "keepBoth" };              // diverged without resolution: INVALID_STATE {state:"needsResolution"}
                          result: { status: "linked" | "unchanged"; written: string[]; sync: InstructionsSyncStatus } }; // — — host
  "projectConfig.update": { args: { projectId: ProjectId; patch: JsonObject /* null removes a key */; expectedRevision: string | null };
                          result: { revision: string } };                                             // —      —    host
  "projectConfig.setPersonal": { args: { projectId: ProjectId; layer: AgentSettingsLayer | null; expectedRev: number };
                          result: { rev: number } };                                                  // —      —    host
  "presets.save":       { args: { preset: Omit<AgentPreset, "builtin">; expectedRev?: number }; result: { id: string; rev: number } }; // — — host
  "presets.remove":     { args: { id: string }; result: {} };                                         // —      —    host

  "engine.drain":       { args: { mode: "wait" | "stop" }; result: {} };                              // —      —    host
  "engine.setBackground": { args: { enabled: boolean }; result: {} };                                 // settings opt host

  // ── Host actions (local principal only) [A1] ──
  "host.openUrl":       { args: { url: string /* http/https only */ }; result: {} };
  "host.openInEditor":  { args: { path: string; line?: number; column?: number; checkoutId?: CheckoutId }; result: {} }; // real path (links and junctions resolved) must lie inside a known project or checkout; a relative path needs checkoutId
  "host.reveal":        { args: { threadId: ThreadId; path: string } | { projectId: ProjectId }; result: {} }; // shows it in File Explorer or Finder, never opens or runs it (§5.5d)
  "host.openTerminal":  { args: { checkoutId: CheckoutId }; result: {} };                             // launches the user's own terminal app
}
```

### 4.4 Query list

```ts
interface Queries {
  "sub.open":           { params: SubOpenParams; result: SubOpenResult };
  "sub.close":          { params: { subId: string }; result: {} };
  "thread.items":       { params: { threadId: ThreadId; beforeSeq?: number; afterSeq?: number; limit?: number /* ≤200, default 100 */;
                                    itemIds?: ItemId[] /* ≤20: only these, for a feedback card about a reply that isn't loaded */ };
                          result: { items: Item[] /* by seq; fewer than `limit` past 1 MiB, so go by hasMore */; hasMore: boolean; turns?: Turn[] /* those of `items`, newest first, to 1 MiB */ } };
  "thread.turns":       { params: { threadId: ThreadId; beforeSeq?: number; limit?: number /* ≤100 */ }; result: { turns: Turn[]; hasMore: boolean } };
  "threads.list":       { params: { projectId?: ProjectId; archived?: boolean; cursor?: string; limit?: number }; result: { threads: Thread[]; cursor?: string } };
                          // never lists a removed thread (§5.3b), archived or not
  "cleanup.preview":    { params: { projects: ProjectId[]; threads: ThreadId[] } /* ≤1000 each */;
                          result: { projects: CleanupProject[]; threads: CleanupThread[] } };        // §5.3b
  "disk.preview":       { params: {}; result: { folders: DiskFolder[] /* largest first */ } };       // [M4.6] §5.10b
  "diff.summary":       { params: { threadId: ThreadId; scope: DiffScope }; result: DiffSummary };
  "diff.file":          { params: { threadId: ThreadId; scope: DiffScope; path: string; from?: string /* a renamed file's old path */;
                            contextLines?: number /* default 3 */ };
                          result: FileDiff };                 // ≤ 2 MiB; else truncated: true
                          // scope `snapshots` still answers once the attempt's worktree was removed
  "attempt.changesPreview": { params: { threadId: ThreadId }; result: RequestChangesPreview };        // [M4.5] §5.4a
  "attempt.totals":     { params: { taskId: TaskId }; result: { attempts: AttemptTotals[] /* oldest first */ } }; // [M4.5] §5.4a
  "receipt.get":        { params: { receiptId: ReceiptId }; result: { receipt: Receipt; checkRuns: CheckRun[] /* checkRunIds, then reproRunIds */ } };
  "receipt.list":       { params: { threadId: ThreadId; limit?: number }; result: { receipts: Receipt[] } };
  // Requests routed to a parent agent (decisions/0006), any state, oldest first: those a thread's
  // sub-agents sent it, or those a sub-agent sent. For the agents record's tally (M3.12).
  "child.requests":     { params: { threadId: ThreadId; limit?: number /* ≤ 500, default 200 */ }; result: { requests: Request[] } };
  // From the project's files only (package.json, Cargo, Python…), best first, without what's saved.
  "runConfig.suggest":  { params: { projectId: ProjectId; threadId?: ThreadId /* its checkout */ }; result: { suggestions: (RunCommandDraft & { reason: string })[] } };
  "checks.suggest":     { params: { projectId: ProjectId }; result: { suggestions: CheckDraft[] } };
  "checkRun.get":       { params: { checkRunId: CheckRunId }; result: { checkRun: CheckRun } };
  "criteria.history":   { params: { criterionId: CriterionId; threadId?: ThreadId; limit?: number /* ≤ 200, default 50 */ };
                          result: { criterion: Criterion; versions: CriterionVersion[]; evaluations: CriterionEvaluation[] } };  // [M4.1] §5.4
                          // newest first; revoked and stale verdicts included, and a removed criterion's too
  "checkout.liveTree":  { params: { threadId: ThreadId }; result: { tree: string | null } };        // [M4.1] the files as they are now;
                          // null without a Git checkout, or when it can't be read. What a sign-off is bound to (§5.4).
                          // A removed worktree's is its newest Receipt's
  "output.read":        { params: { outputId: OutputId; offset: number; length: number /* ≤ 1 MiB */ }; result: { data: string; offset: number; eof: boolean } };
  "blob.read":          { params: { digest: string; offset?: number; length?: number /* ≤ 4 MiB */ }; result: { dataBase64: string; size: number; mime: string } };
                          // only blobs a row still references (else NOT_FOUND); `mime` is what the owner stored it as.
                          // The only way a client gets image bytes or a large visual's content: never a file path.
  "checkout.list":      { params: { projectId: ProjectId }; result: { checkouts: Checkout[] } };
  "handoff.preview":    { params: { sourceThreadId: ThreadId; target: BindingInput; excerptItemIds?: ItemId[] }; result: HandoffPreview };
  "undo.preview":       { params: { threadId: ThreadId; turnId: TurnId }; result: UndoPreview };     // §6 "Undo this turn"
  "project.gitState":   { params: { projectId: ProjectId }; result: ProjectGitState };                 // what the new-thread screen offers
  "files.search":       { params: ({ threadId: ThreadId } | { projectId: ProjectId }) & { query: string /* ≤ 256 */; limit?: number /* ≤ 100, default 50 */ };
                          result: { files: { path: string }[]; truncated: boolean } };              // §5.5b
  "files.locate":       { params: { threadId: ThreadId; paths: string[] /* ≤ 200 of ≤ 1,024 characters */ };
                          result: { files: { path: string /* as asked */; fullPath: string; dir: boolean }[] } }; // only those that exist (§5.5d)
  "messages.search":    { params: { query: string /* ≤ 256 */; limit?: number /* ≤ 50, default 20 */ };
                          result: { matches: MessageMatch[]; more: number; reading: boolean } };    // §5.5e
  "land.preview":       { params: { threadId: ThreadId }; result: LandPreview };                     // [M4.8] §6 "Land"
  "land.pullRequest":   { params: { threadId: ThreadId }; result: PullRequestInfo };                 // asks GitHub now; §6 "Land"
  "git.remote":         { params: { projectId: ProjectId }; result: RemoteStatus };                  // asks the remote now; §6 "Remotes"
  "github.repositories": { params: {}; result: { repositories: GitHubRepository[] /* last pushed first */; more: boolean } }; // INVALID_STATE unless signed in
  "github.status":      { params: {}; result: { identity: "own" | "github" | "none" } };              // who a new project's commits would be made as (§5.10c)
  "updates.agents":     { params: { provider: ProviderId }; result: { running: number } };           // turns running on that provider's program (§5.10d)
  "plan.list":          { params: { projectId: ProjectId }; result: { plans: PlanFile[] /* ≤ 50, the likeliest first */ } }; // [M5] §5.12
  "plan.read":          { params: { projectId: ProjectId; path: string }; result: PlanBoard };
  "plan.tickPreview":   { params: { taskId: TaskId; item?: string /* a key from `choices` */ }; result: PlanTickPreview };
  "relay.preview":      { params: { threadId: ThreadId } | { projectId: ProjectId; provider: ProviderId; isolated?: boolean }; result: ContextPreview };
  "thread.agentContext": { params: { threadId: ThreadId }; result: AgentContext };       // §5.10, M3.6
  "providers.models":   { params: { provider: ProviderId }; result: { models: ModelInfo[] } };
  "titles.models":      { params: {}; result: { providers: { provider: ProviderId; models: ModelInfo[]; suggested: string | null }[];
                                    automatic: { provider: ProviderId; model: string } | null } };
                                                           // M3.22: ready providers with a read-only mode; `suggested` = its cheapest model.
                                                           // automatic (decisions/0017, 9): who writes titles while settings.titles.provider is
                                                           // null; null = nobody, so none are written. Ask again when a provider is reported again
  "usage.query":        { params: UsageQuery; result: { rows: UsageRow[]; pricingTableDate: string } };
  "usage.history":      { params: UsageHistoryQuery; result: UsageHistory };          // [M3.35] §5.9, capability usageHistory
  "voice.status":       { params: {}; result: { configured: boolean; provider?: "openai" | "openrouter" } };
  "instructions.overview": { params: { projectId: ProjectId }; result: InstructionsOverview };
  "instructions.read":  { params: { projectId: ProjectId; path: string /* relPath, or a path the overview lists */ };
                          result: { path: string; exists: boolean; text: string; revision: string | null; bytes: number;
                                    readOnly: boolean; editable: boolean; reason?: "tooLarge" | "unsupportedEncoding" | "unreadable" } };
  "projectConfig.get":  { params: { projectId: ProjectId };
                          result: { file: ProjectConfigFile; personal: { layer: AgentSettingsLayer | null; rev: number }; resolved: ResolvedAgentConfig } };
  "presets.list":       { params: {}; result: { presets: (AgentPreset & { rev?: number })[] } };
  "followUp.list":      { params: { projectId?: ProjectId; statuses?: FollowUpStatus[]; limit?: number /* ≤ 500, default 100 */ };
                          result: { followUps: FollowUp[] } };                                      // newest first (followups.md §3)
}
```

---

## 5. Entity types

### 5.1 IDs and primitives

```ts
// Prefixed ULIDs; opaque to clients. Unique per host; pair with hostId across hosts.
type HostId = `hst_${string}`;  type ProjectId = `prj_${string}`;  type TaskId = `tsk_${string}`;
type ThreadId = `thr_${string}`; type TurnId = `trn_${string}`;   type QueueEntryId = `que_${string}`;
type RequestId = `req_${string}`; type ItemId = `itm_${string}`;  type ReceiptId = `rcp_${string}`;
type CheckId = `chk_${string}`;  type CheckRunId = `ckr_${string}`; type CheckoutId = `cko_${string}`;
type SnapshotId = `snp_${string}`; type CriterionId = `crt_${string}`; type EvaluationId = `evl_${string}`;
type FindingId = `fnd_${string}`; type ReviewRunId = `rvw_${string}`;
type ChildTaskId = `dlg_${string}`; /* delegated tasks; see subagents.md §3.2 */
type RunSessionId = `rns_${string}`; type RunCommandId = `rcm_${string}`; type RunFindId = `rnf_${string}`; type TerminalId = `trm_${string}`;
type OutputId = `out_${string}`;
type Uuid = string; type Iso = string;
type ProviderId = "claude" | "codex" | "openrouter" | "cursor"; // "openrouter" runs on Codex, Cursor through ACP (decisions/0010); "acp:<agent>" in 2.1
type AccessLevel = "readOnly" | "ask" | "autoEdit" | "full";   // Mythra's ordering of provider modes
interface BlobRef { digest: string /* sha256 */; size: number; mime: string; name?: string }
```

### 5.2 Engine, providers, settings

```ts
interface EngineStatus {
  hostId: HostId; hostName: string; version: string; instanceId: string; protocol: number;
  state: "ready" | "draining" | "stopping";               // see lifecycle.md §10
  background: boolean;                                     // "Keep running in background"
  dispatch: "open" | "draining" | "diskFull";
  disk: { dataBytes: number; worktreeBytes: number; snapshotRefBytes?: number; freeBytes: number };
  clients: number; activeTurns: number; activeRunSessions: number;
}
interface ProviderInfo {
  id: ProviderId;
  displayName?: string;  // the product name the adapter reports ("Claude Code"); clients show it, never a name from `id`
  logo?: string;         // bundled artwork key ("claude", "codex"); unknown or absent → a neutral mark
  status: "ready" | "notInstalled" | "tooOld" | "signedOut" | "billingAmbiguous" | "needsSetup" | "error";
  // "needsSetup": nothing is broken; the user has to give it something first (OpenRouter, or Claude
  // and Codex on API-key billing: a key).
  version?: string; minVersion: string; binaryPath?: string;
  auth: AuthSource; isolated: boolean; capabilities: Capabilities; error?: string;
  apiKey?: ProviderKeyInfo; // a key Mythra keeps in the OS keychain; set with providers.setKey/clearKey
  billingOptions?: BillingOptions; // the user chooses who pays: their sign-in or the key above
  accounts?: ProviderAccount[];    // M3.38: it runs more than one sign-in; the user's own first. status and auth above are its
  signIns?: SignInRun[];           // U2: sign-ins started from Mythra since the engine started, the last of each account
}
// One sign-in, as last detected (M3.38, decisions/0013). "main" is the user's own (~/.claude, ~/.codex,
// or what CLAUDE_CONFIG_DIR / CODEX_HOME name). Mythra never signs it out, and only the
// user's click signs it in again. email is shown
// to the user only and never logged.
type AccountId = string;          // "main", or [a-z0-9]{1,32}: an extra account, named after its folder
interface ProviderAccount { id: AccountId; name: string; main: boolean; default: boolean; status: ProviderInfo["status"]; auth: AuthSource; email?: string; error?: string }
interface AccountRecord { id: AccountId; name: string /* 1–40 */ }
// A sign-in the user started from Mythra (U2). "done" only once the provider's login finished well and a
// detection made after that says ready. A cancelled one is gone from the list.
interface SignInRun {
  id: TerminalId; accountId: AccountId; startedAt: Iso; endedAt?: Iso;
  state: "starting" | "browser" /* the user signs in there */ | "checking" /* detecting it again */ | "done" | "failed";
  who?: string;          // with "done": who is signed in now, as the provider says it
  problem?: string;      // with "failed": why
  outputId?: OutputId;   // the login runs in a terminal: its text; terminal.input and terminal.resize take the run's id
  url?: string;          // the page to sign in on, for a login without a terminal
  needsUser?: boolean;   // it can't go on by itself: no browser opened, or it asks for something
}
// Never the key. "note" says who else uses the key and what saving or removing it changes (the
// OpenRouter key is the dictation key: the keychain keeps one). "rejected": the provider answered
// 401 or 403 to the saved key, and the user has to replace it.
interface ProviderKeyInfo { label: string /* "OpenRouter API key" */; saved: boolean; getKeyUrl?: string /* https */; note?: string; rejected?: boolean }
// Claude and Codex (decisions/0011). "selected" is what new sessions bill, from
// `settings.providers.<id>.billing`; a running turn keeps the billing it started with.
interface BillingOptions { selected: BillingChoice; signInLabel: string /* "Your Claude sign-in" */ }
type BillingChoice = "subscription" | "apiKey";
interface AuthSource { billing: "subscription" | "apiKey" | "cloud" | "unknown"; label: string /* "ChatGPT Pro 100", "Claude Ultra", "API key" */; fingerprint: string /* hash; changes when the account changes */ }
interface Capabilities {
  steer: boolean; interrupt: boolean; resume: boolean; approvals: boolean; questions: boolean; images: boolean;
  permissionModes: PermissionMode[]; efforts: string[] | null; mythraTools: boolean; nativeSubagents: boolean;
  skills: "native" | "injected" | "none";
  mythraAsk?: boolean; // its own question tool can't be relied on, so its agents also get `mythra_ask`
  credits?: boolean; // M3.34: it reports the prepaid credits left on its key (ProviderCredits)
  signIn?: boolean; // U2: it can be signed in from Mythra (accounts.signIn)
}
interface PermissionMode {
  id: string /* provider-native */; label: string; level: AccessLevel;
  // What holds the mode to its level, so a client can say what it allows without a provider name.
  // "osSandbox": commands run in an OS sandbox that reads most of the disk and, in a mode that
  // writes, writes only in the thread's checkout, its Git data and the user's temp folder.
  // "approvalOnly": only the agent's permission check; a command the user allows runs with the
  // user's full access. "none": nothing.
  // Each mode says its own, so one provider's levels can differ: Codex's Ask first is
  // "approvalOnly" while its Read only and Edit files are "osSandbox" (decisions/0009).
  // Absent (older engines, adapters that don't say): clients claim nothing.
  enforcement?: "osSandbox" | "approvalOnly" | "none";
}
interface ModelInfo { id: string; provider: ProviderId; label: string; efforts?: string[]; default?: boolean; contextWindow?: number; pricingKey?: string;
                     unlisted?: boolean /* the installed program runs it but doesn't list it yet; refused, the turn fails and says so */ }
// A saved model id is looked up by `id`, else by `pricingKey` (findModel): a program that starts listing
// it under an alias keeps favorites, defaults and roles working.
interface Settings {
  rev: number;
  providers: Record<ProviderId, { isolated: boolean; billing?: BillingChoice /* absent: the sign-in */; defaultModel?: string; defaultEffort?: string; defaultPermissionMode?: string;
               accounts?: AccountRecord[]; mainAccountName?: string /* absent: "Main" */; defaultAccount?: AccountId /* absent: main */ }>;
                                                           // M3.38: the three account fields change only through accounts.*;
                                                           // settings.update can't set them
  engine: { keepRunningInBackground: boolean; idleExitMinutes: 10 };
  editor: { command?: string /* default: system association */ };
  terminal: { shell?: string };
  voice: { provider?: "openai" | "openrouter"; model?: string; pushToTalkKey?: string };
  relay: { hintDismissed: boolean };
  worktrees: { root: string /* short path on Windows, e.g. C:\mw */; diskBudgetBytes?: number };
                                                           // M4.6; absent = no budget. A patch with null takes it away
  remote: { hosts: string[]; origins: string[] };          // [M6]
  notifications?: { enabled: boolean };                    // desktop shell toasts; absent = on
  titles?: { enabled: boolean; provider: ProviderId | null; model: string | null };
                                                           // M3.22; absent = { enabled: true, provider: null, model: null };
                                                           // null provider = automatic (titles.models › automatic);
                                                           // a provider with a null model = its cheapest model
  window?: { onClose: "quit" | "tray" };                   // M3.23, read by the desktop shell; absent = "quit"
  subagentGuidance?: string;                               // M3.24, ≤ 2,000 chars; "" or absent = none. Added to the
                                                           // instructions of sessions that can delegate, from their next run
  subagentsAtOnce?: { perThread: number | null; machine: number | null };
                                                           // M7.8 I6 (decisions/0022); absent = { perThread: 6, machine: 12 }. The
                                                           // most sub-agents at work at once, whole numbers from 1; null = no
                                                           // limit. More wait (subagents.md §6). A patch can name one of the two
  usage?: { show: "remaining" | "used"; pinned?: string | null };
                                                           // pinned (decisions/0017, F2): what the sidebar's Usage row shows, a
                                                           // ProviderLimit's id or "apiSpend"; null or absent = the default.
                                                           // show: M3.37; absent = "remaining". How every limit and budget
                                                           // reads; warnings come at the same point either way
  inbox?: { pinned: ThreadId[] /* ≤ 50 */; order: ThreadId[] /* ≤ 200 */ };
                                                           // M4.6 (product.md §2.8); absent = the default order. `pinned` stay on
                                                           // top in this order, `order` come first in their sections in this
                                                           // order. A patch replaces a whole list
  favoriteModels?: { provider: ProviderId; model: string }[] /* ≤ 100 */;
                                                           // M7.8 F3 (decisions/0017); absent = none. Starred in the model picker,
                                                           // in the user's order: the first whose provider is ready is the
                                                           // default for new threads (F13). A model its provider no longer
                                                           // offers stays listed. A patch replaces the whole list
  defaultEffort?: string;                                  // M7.8 F14; absent = "medium". The effort new threads start with, or the
                                                           // nearest one the model has (`startingEffort`)
  onboarding?: { state: "active" | "later" | "finished";
                 step: "welcome" | "agents" | "github" | "project" | "look" | "tour";
                 returning?: boolean };
                                                           // the first-run setup (decisions/0019, G12), which everyone gets once. The
                                                           // engine starts it, on "welcome", for a new data folder and for one from
                                                           // before it; absent = an engine without it. `returning` is the engine's,
                                                           // never patched: the user had 1.x or an older 2.0. "active" opens with the
                                                           // app, "later" was left and can be gone back to. "finished" is for
                                                           // good: later patches to `onboarding` change nothing
  usageCounts?: { enabled: boolean };                      // "Share anonymous usage counts" (decisions/0023); absent = on
}
type SettingsPatch = DeepPartial<Omit<Settings, "rev">>;
```

### 5.3 Projects, checkouts, snapshots, checks

```ts
interface Project {
  id: ProjectId; rev: number; name: string; path: string; hostId: HostId;
  kind: "git" | "folder"; state: "ready" | "missing" | "removed"; trusted: boolean;
  hasCommit?: boolean;                                     // git: HEAD has a commit. False: nothing to make a worktree from (GIT-019).
                                                           // The engine keeps it current; absent when it can't be read
  worktreeSetupCommand: string | null; defaultProvider?: ProviderId; defaultModel?: string;
  createdAt: Iso;
  builtin?: "chats";                                       // the engine's own chats project (§5.3a)
}
interface ProjectGitSetup {                                // what Mythra did about a folder's Git (GIT-044)
  initialized: boolean; committed: boolean; files: number; // a repository made; its first commit, and how many files that has
  wroteIgnore: boolean; leftOut: LeftOutFile[] /* ≤ 50 */; leftOutCount: number;
  problem: string | null;                                  // why there's no repository or no commit, to show as it is
}
interface LeftOutFile { path: string; reason: "secret" | "large" /* over 50 MB */ | "repository" }
interface ProjectGitState {                                // `project.gitState`; empty for a plain folder
  current: string | null; fallback: string | null;         // the branch checked out (null: detached), and the repository's default
  branches: string[];                                      // local ones, the latest commit first, without `mythra/*`
  uncommitted: { count: number; files: string[] /* ≤ 20 */ } | null;
}
interface Checkout {
  id: CheckoutId; rev: number; projectId: ProjectId;
  kind: "worktree" | "projectFolder" | "conversationOnly";
  path: string; identity: string;                          // resolved real path + volume/file id; junction-safe
  branch?: string; baseCommit?: string;
  lease: CheckoutLease;
  setup: "none" | "pending" | "running" | "done" | "failed";
  diskBytes?: number; createdAt: Iso;
  removedAt?: Iso;                                         // a removed worktree; its threads can't send
}
interface CheckoutLease {
  state: "free" | "held" | "quarantined";
  writer?: { kind: "turnGroup"; threadId: ThreadId } | { kind: "checkRun"; checkRunId: CheckRunId } | { kind: "gitOp"; op: "keep" | "handoff" | "remove" | "land" | "undo" | "tick" | "commit" };
  shared: { runSessions: number; terminals: number };
  quarantine?: { pid: number; exePath: string; since: Iso };
}
interface Snapshot { id: SnapshotId; checkoutId: CheckoutId; head: string; tree: string; capturedAt: Iso; kind: "base" | "turnStart" | "turnEnd" | "checkBefore" | "checkAfter" | "handoff" | "undo" /* the tree just before an undo, for Redo */ }

interface CheckDraft { name: string; command: string; cwd?: string /* relative */; kind: "candidate" | "reproduction" /* [M4] */; timeoutSec?: number /* default 600 */; inputs?: string[] /* files whose hash pins the definition, e.g. package.json */ }
interface CheckDefinition extends CheckDraft {
  id: CheckId; rev: number; projectId: ProjectId; version: number;
  state: "approved" | "needsReapproval" | "disabled";
  inputHashes: Record<string, string>; approvedAt: Iso; approvedBy: string;
  taskId?: TaskId;                                         // [M4.1] made for a done criterion: runs for this task's attempts only (§5.4)
  pinnedFiles?: { path: string; digest: string }[];        // [M4] reproduction scripts
}
interface CheckRun {
  id: CheckRunId; checkId: CheckId; checkVersion: number; threadId: ThreadId;
  turnId?: TurnId;                                         // the turn whose end started it; absent: by hand, or by Land
  kind?: "candidate" | "reproduction";                     // absent: candidate. A reproduction ran on a disposable tree, so `cwd` is relative to it [M4.4]
  target: "attempt" | "base";                              // base: a reproduction on the files the task started from [M4.4]
  needsReview?: { kind: "reproScriptUnapproved" | "testsDeleted" | "testsSkipped" | "testsModified" | "configChanged" | "reproScriptEdited" /* only on runs from before `replacedScripts` */; paths: string[] }[];
                                                           // how the attempt changed what judges it: a pass proves nothing until the user looks [M4.4]
  replacedScripts?: string[];                              // the approved scripts the attempt edited or deleted: the approved versions ran, so this alone takes nothing from a pass (decisions/0016)
  tree: string; treeAfter?: string;                        // before/after snapshots
  status: "queued" | "preparing" | "running" | "verifying" | "passed" | "failed" | "errored" | "timedOut" | "cancelled";
  cancelReason?: "user" | "superseded" | "engineStopped";
  exitCode?: number; durationMs?: number; mutated?: boolean; mutatedFiles?: string[];
  command: string; cwd: string; toolchain: Record<string, string> /* e.g. node, pnpm versions */;
  outputId: OutputId; outputTruncated: boolean;            // bounded: 4 MiB kept
  freshness?: Freshness;                                   // [M4.2] on `passed` and `failed` runs; computed when served, never stored (§5.4)
  startedAt?: Iso; endedAt?: Iso;
}
type Freshness = { state: "current" } | { state: "stale"; reasons: ("treeChanged" | "definitionChanged" | "criterionChanged" | "baseChanged")[] } | { state: "unknown" /* the tree is being read, or can't be */ };
```

### 5.3a Chats [A1] (decisions/0010)

A chat is a thread with no project of the user's. Each host has one **chats project** (`builtin: "chats"`),
which the engine makes on the first `chat.create` and keeps: `kind: "folder"`, never trusted, its `path` the
chats folder beside the state folder (`~/.mythra/code-chats`, never inside it: CODEX-056). Each chat gets
its own empty folder there, named after its thread id, as a `conversationOnly` checkout: no lease, no Git,
no snapshots. The engine makes the folder again before a session opens if someone deleted it.

- **No project tools.** `thread.create`, `project.update|trust|remove|restore|relink|setUpGit|commitChanges`,
  `runConfig.edit|find`, `runSession.start`, `checks.save|run`, `terminal.open`, `host.openTerminal`,
  `instructions.write|link`, `projectConfig.update|setPersonal`, `checkout.remove`, `git.removeLock`,
  `attempt.keep|finishKeep|tryAnother`, `review.start` and `land.start` on the chats project or one of its threads fail with
  `INVALID_STATE` and one calm reason. Everything else works as in a project: streaming,
  requests, queue, hand-off to the same checkout, sub-agents (sharing the chat's folder; a worktree is
  refused), visuals, archive. `criteria.pin` is refused too, as in any folder that isn't Git (`NOT_GIT`, §5.4).
- **`/mcp`.** An agent in a chat is told so, isn't offered `mythra_run_*`
  or `mythra_checks_*`, and gets `refused` if it calls one anyway. It can start other chats with
  `mythra_thread_launch`, but no project threads.
- **Adopting.** `project.add` and `project.create` refuse the chats folder and anything inside it.
- **Clients** tell the chats project by `builtin`, never by name or path. It is in the `projects` topic
  like any project; clients list its threads as chats and leave it out wherever the user picks a project.
- **Why a project, not an optional `projectId`.** Every thread keeps a project, so routes, `threads.list`,
  the Desk, usage, hand-off, sub-agents and bulk cleanup (M3.30) need nothing new, and the wire change
  is additive (an optional field, a command, a capability). The gates that already
  exist fail closed for it: an untrusted project gets no Run, checks or setup, and a folder that isn't Git
  gets no worktrees, snapshots, Receipt, Keep or Land. A nullable `projectId` would have meant rebuilding
  five tables and a protocol bump, and every reader asking "which project?" anew.

### 5.3b Bulk cleanup [A1] (decisions/0010, PLAN M3.30)

The sidebar's Edit mode selects projects, threads and chats and removes them in one command. Removing
takes them **out of Mythra only**: the user's project folders and files are never deleted. The only
folders that go are ones Mythra made for a removed thread (its managed worktree, through Git, which
refuses one Mythra didn't make; a chat's own folder, whose links are removed as links and never followed),
and only when no thread that stays uses them. A project folder (`projectFolder` checkout) is never touched.

```ts
type CleanupBlocked = "waiting" | "running" | "checks" | "run" | "setup" | "quarantined" | "busy";
interface CleanupThread {
  id: ThreadId; rev: number; projectId: ProjectId; title: string; state: Thread["state"];
  subagents: number;                       // its sub-agent threads, which go with it
  blocked?: CleanupBlocked;                // why it stays for now: work goes on in it or a sub-agent
  loses?: { kind: "changes" | "files"; count: number };  // uncommitted files in its worktrees, files in a chat's folder
}
interface CleanupProject { id: ProjectId; rev: number; name: string; threads: CleanupThread[] /* every one not removed */ }
type CleanupTarget =
  | { type: "project"; id: ProjectId; rev: number }
  | { type: "thread"; id: ThreadId; rev: number; discard?: boolean };  // discard: the user agreed to lose `loses`
interface CleanupResult {
  removed: { projects: number; threads: number };
  notRemoved: { type: "project" | "thread"; id: ProjectId | ThreadId; code: ErrorCode; reason: string }[];
  keptBranches: string[];                  // branches of removed worktrees with commits merged nowhere else
  freedBytes: number;
}
```

- **The confirm step reads `cleanup.preview`.** A selected project brings every thread in it that isn't
  removed (archived and handed-off ones too); each top-level thread says what keeps it (`blocked`) or what
  it would lose (`loses`). Sub-agent threads aren't targets: they go with the thread that started them.
- **Work that's going on stays.** A thread whose turn, or a sub-agent's, is starting, running, stopping,
  unresolved or waiting on the user, or that has checks, a Run session or a terminal going, a worktree
  still being set up, or a quarantined or busy checkout, is not removed: `THREAD_BUSY`,
  `CHECKOUT_QUARANTINED` or `LEASE_BUSY` with a reason. Removal never stops anything (a command result
  never waits for an agent, §4.1); the user stops it the usual way, then removes it. A queued turn isn't
  work yet: it's cancelled (T4) and held or pending queue entries are dropped, as when archiving.
- **Unkept changes go only with consent.** Without `discard`, a thread whose folders would lose anything
  stays (`INVALID_STATE`, "It has changes that weren't kept"); the check runs again at removal, so changes
  made after the preview are never lost silently. Commits on a removed worktree's branch are never lost:
  the branch stays when they're merged nowhere else (`keptBranches`).
- **One command, each target on its own.** `cleanup.remove` is claimed once (§4.1). Threads go first, one
  at a time: the revision checks against the preview's (`REVISION_CONFLICT` otherwise), the folders are
  deleted under a Git-op lease with idle provider processes closed first (PLATFORM-028), then the thread
  and its sub-agents are archived and marked `removedAt`, deepest first, each in its own transaction.
  Projects go last with the receipt, and only when every thread in them is removed ("N threads in it
  stay" otherwise); the chats project always stays (its chats can go). Every target that stays is in
  `notRemoved`; a resend after a crash runs again and counts what's removed already as removed.
- **Removed is a soft delete that lasts.** The rows stay as the record: a project in state `removed`
  (hidden, as `project.remove`), a thread `archived` with `removedAt`. A removed thread is never listed by
  `threads.list`, its topic reads as `NOT_FOUND`, and every command about it is refused as `NOT_FOUND`
  except those that end work (`turn.stop`, `child.cancel`, `followUp.cancel`, `runSession.stop`,
  `checks.cancel`, `review.cancel`, `terminal.close`, `request.answer`). Nothing restores it; adding the same folder again
  makes a new project.
- **One project from its ⋯ menu** ("Remove from Mythra…", decisions/0019, G10) is this same command, with the
  project and every thread in it as targets. The client sends it only when no thread is `blocked`, so a
  project with work going on stays whole. `project.remove` only hides a project and leaves its threads and
  worktrees; the UI doesn't use it.
- **What's left of a removed project.** Its checkout leases are free by then: work that holds one keeps
  its thread, and so the project. Trust, checks, Run commands and personal agent settings belong to the
  removed project, so the new one starts without them; `.mythra/project.json` and the instructions files
  are in the user's folder and apply again. Usage history keeps its numbers.

### 5.4 Tasks, criteria

```ts
interface Task {
  id: TaskId; rev: number; projectId: ProjectId; title: string;
  state: "open" | "kept" | "abandoned" | "archived";
  baseSnapshotId: SnapshotId | null;                       // null for non-Git
  baseBranch?: string;                                     // the user's branch it started from, where it lands; absent without one, and on older tasks
  request: { itemId: ItemId; text: string };               // the original first message
  parentChildTaskId?: ChildTaskId;                         // set when this task is a managed child
  planItem?: TaskPlanItem;                                 // [M5] set when it was sent from a plan (§5.12)
  createdAt: Iso;
}
type CriterionKind = "statement" | "command" | "manual";   // [M4.1]
interface Criterion {
  id: CriterionId; rev: number; taskId: TaskId; kind: CriterionKind; text: string;
  version: number;                                         // 1, then one more for each edit that changes it
  checkId?: CheckId;                                       // command: the check that proves it
  sourceItemId?: ItemId;                                   // the message, or the command in the Work log, it was pinned from
  removed: boolean;
}
interface CriterionVersion { version: number; text: string; checkId?: CheckId; at: Iso }  // criteria.history
interface CriterionEvaluation {                            // [M4.1] one verdict: a criterion, on an attempt, for a tree
  id: EvaluationId; criterionId: CriterionId; criterionVersion: number; threadId: ThreadId; tree: string;
  status: "unverified" | "passed" | "failed" | "signedOff" | "overridden" | "claimed";
  evidence: { kind: "checkRun"; checkRunId: CheckRunId } | { kind: "signOff"; by: string; note?: string } | { kind: "override"; by: string; reason: string } | { kind: "agentReport"; itemId: ItemId } | { kind: "none" };
  freshness: Freshness; at: Iso;                           // at: when the evidence was made (a check run's end)
  revokedAt?: Iso;                                         // criteria.revoke: only history from then on
}
```

**Done criteria** (M4.1, capability `criteria`; rules in product.md §2.3, the table in lifecycle.md §9.4).

- **Criteria belong to the task, verdicts to one attempt of it.** Every attempt with that `taskId`, however it
  was made (hand-off, another approach), reads the same criteria at their current version. Nothing is
  copied, and a new attempt starts with no verdicts. A managed sub-agent has a task of its own.
- **Versions.** `criteria.edit` makes the next version when the text or the check differs, and answers with the
  current one when nothing does. A verdict keeps the version it judged and turns stale (`criterionChanged`);
  `criteria.history` has every version's text. A removed criterion arrives on the topic once more, with
  `removed: true`, and is gone from later snapshots.
- **A `command` is proven by a check**: the `checkId` given, else the project's candidate check with the same
  command at the project's root, else one the engine makes for this task (`CheckDefinition.taskId`). Such a check
  runs after this task's turns, in Land and in `checks.run` like any approved check, and never for another task.
  Making one, or giving it a new command, approves a command to run on this machine: it needs scope `host`
  (`FORBIDDEN`) and a trusted project (`PROJECT_UNTRUSTED`). When its last criterion goes, it's disabled, and its
  runs stay. `checks.remove` refuses a check a criterion still uses (`INVALID_STATE {state:"criterion"}`), and
  a check that's turned off can't be linked (`INVALID_STATE {state:"disabled"}`).
- **A reproduction check proves one too** (M4.4), when `checkId` names it; the engine never picks or makes one
  by itself. Its run on the attempt is the evidence, never the one on the base, and a pass that `needsReview`
  gives no verdict. It stays approved when its last criterion goes. `checks.run` runs it on the latest
  Receipt's files, so once those changed only the next Receipt can make its verdict current.
- **Editing a command.** With `checkId` left out, the criterion keeps its check, unless the old text was that
  check's command and the new one isn't: then the engine finds or makes the one for the new text. `null` does
  that in any case. A command is one line (`INVALID_PARAMS`).
- **Pinning runs nothing.** When the check already has a result on an attempt, that's the verdict at once.
- Pinning what's already pinned (same kind and text) answers with that criterion.
- **Git projects only.** A verdict is bound to a tree, so a chat or a folder project refuses `criteria.pin`
  (`NOT_GIT`).

**Who writes a verdict**

| `status` | Written by | When |
| --- | --- | --- |
| `passed`, `failed` | the engine | A run of the linked check ends `passed` or `failed`, for the run's tree. A run that errored, timed out or was cancelled gives no verdict, nor does a pass that needs review (M4.4). |
| `signedOff` | `criteria.signOff` | `statement` and `manual` only (`INVALID_STATE {state:"command"}` otherwise). |
| `overridden` | `criteria.override` | Only over a `command` verdict that is `failed` and current (`INVALID_STATE {state:"notFailed"}`). |
| `claimed` | the engine | With the Receipt, when the agent's report names the criterion's text under `verified`. |
| `unverified` | nobody | How a criterion without a verdict reads. The engine never sends one. |

A sign-off or an override names the `tree` the user looked at: `checkout.liveTree`, or the Receipt's while the
Receipt is current. If the checkout holds another tree by then, nothing is written (`STALE_EVIDENCE`). The
attempt must be open. `criteria.revoke` takes either back: the verdict stays in the history with `revokedAt`,
and the one before it counts again.

**The verdict that counts** is one pure function, `verdictOf(criterion, evaluations, threadId)` in
`@mythra/protocol`, which the engine and every client use: revoked verdicts are out, a claim counts only
when there's nothing else, a current verdict beats a stale one, and then the latest wins. **`isMet(criterion,
verdict)`** is the only test of "done": `passed` or `signedOff`, and current. An override, a claim and a stale
pass are never met. Don't test `status` for a pass anywhere else.

**Freshness** (M4.2, capability `staleness`; the rule is lifecycle.md §9.3) is never stored. The engine
computes it whenever it serves a `criterionEvaluation`, a `receipt` or a `passed` or `failed` `checkRun`.

- While a client is subscribed to a thread or its task, the engine watches that checkout. After an edit it
  reads the tree again and sends an `upsert` for each entity whose freshness changed, on both topics,
  within a second for a repository of ordinary size. A changed criterion or check definition does the same at once.
- The first snapshot after opening a thread may say `unknown`; the answer follows as `upsert`s.
- An old verdict that can't count any more may stay `unknown` on the topic instead of getting a change of its
  own. `verdictOf` picks right all the same, and `criteria.history` always has the exact freshness.
- Trees are compared by content: putting the files back exactly makes the old verdict current again.
- Nothing is deleted when a verdict goes stale. The topic keeps the newest 50 per attempt and
  criterion, and `criteria.history` reads the rest.

**Building on this.** Another attempt needs only the task's id. A plan item pins its criteria with
`criteria.pin` after `thread.create`, or inside one transaction with core's `engine.pinCriterion`. A new kind of
check decides its verdict in one place, `verdictOfRun` (core, `lifecycle/criterion.ts`). The Receipt reads
the task topic and calls `verdictOf` and `isMet` per attempt.

### 5.4a Findings and Request changes [M4.5]

```ts
type FindingSeverity = "blocker" | "shouldFix" | "note";   // how much it matters; none of them blocks Keep or Land
interface Finding {                                        // a note on lines of one attempt's diff
  id: FindingId; taskId: TaskId; attemptThreadId: ThreadId;
  path: string; startLine: number; endLine: number;        // where its lines are now; endLine is the last one.
                                                           // "" and 0: on no line (only a second opinion's)
  side: "new" | "old";                                     // new: lines of the attempt's files; old: lines it removed,
                                                           // numbered as the base has them
  severity: FindingSeverity; body: string;
  source: "user" | "review"; reviewRunId?: ReviewRunId;    // review: the second opinion it came from (M4.7)
  createdAt: Iso; resolvedAt?: Iso;
  // Set by the engine, never by who writes the finding:
  receiptId?: ReceiptId;                                   // the Receipt whose diff `path` and the lines are in
  outdated?: boolean;                                      // its lines are gone from that diff; they say where they last were
  quote?: string;                                          // what the lines say, or said last (≤ 40 lines, ≤ 4000 characters)
}
interface RequestChangesPreview { threadId: ThreadId; text: string /* "" when there's nothing to ask for */;
  refs: ReviewRef[] /* what it was written from, in its order */; findings: number; criteria: number }
interface AttemptTotals { threadId: ThreadId; runs: number /* its own, ended */; durationMs: number /* theirs together */;
  usage: UsageAmount | null /* its sub-agents' included, second opinions on it not; null: nothing reported */;
  instructions?: LaterInstruction[] /* what the user told it after its first message, oldest first */ }
interface LaterInstruction { itemId: ItemId; at: Iso; text: string /* its first 1,000 characters; "" when it was only images */;
  truncated: boolean }
```

A finding belongs to one attempt, and the `task` topic brings the findings of every attempt. It isn't an
aggregate: the commands say what it should be, so they take no `expectRev`, and doing one twice changes nothing.

- **`findings.add`** names the Receipt the user was looking at, so one written while a run ends isn't lost:
  it goes on that Receipt, and the engine then follows its lines to the newest. Its file must be in that
  Receipt's diff and not binary, and the lines must exist there; for `old`, at least one of them must have been
  removed (`INVALID_PARAMS`). An unchanged line of a changed file is fine.
- **The engine follows the lines** after every new Receipt (lifecycle.md §9.5) and sends the finding again
  with its new `path`, lines, `quote` and `receiptId`, or with `outdated: true`. Between a run's end and that,
  `receiptId` is still the Receipt before: **a client pins a finding only to the diff of the Receipt it
  names**. An outdated one stays open and listed, with its quote, until the user resolves it. When a later run
  puts the lines back, it's placed again.
- **`findings.resolve`** and **`findings.reopen`** are the user's. A resolved finding rests where it was;
  reopened, it's followed to the newest Receipt.
- **Inside the engine**, whoever else writes findings (a second opinion, M4.7) uses core's
  `engine.locateFinding` outside any lane, since it asks Git, and `engine.addFinding` in its own transaction.
- **On no line.** A reviewer can also mean a file the attempt didn't change, name lines that aren't there, or
  mean the change as a whole. `locateFinding` refuses those, and `engine.unpinnedFinding` keeps them: `path` is
  empty, both lines are 0, and `body` starts with the place it named. It's listed, resolved and sent like any
  other; there's nothing to follow, and it's never `outdated`. The user's own findings always have lines.

**What an attempt was told later.** Attempts at a task start from the same request, so
`AttemptTotals.instructions` says what one had to go by and another didn't: the user's messages after the
thread's first one, sent as a follow-up, into a run or with Request changes. Only what reached the agent counts.
Left out are a message sent again (`retry`) and what the user didn't write: a wake, a hand-off's briefing, a
parent agent's words. What an agent sends into a thread it launched is stored like the user's, so a client says
"from you" only when no agent launched the thread (`ThreadLaunch`).

**Request changes** sends what's open back to the attempt's agent, and never by itself.

- **`attempt.changesPreview`** writes the message: every open finding, worst first, each with its place and
  what its lines say, then the commands under Done when that fail on the files as they are now. A failure the user
  accepted, a stale one and a statement aren't in it. An outdated finding is, marked as being about an
  earlier version. It's a pure read: the same facts give the same text (at most 24,000 characters, and what
  didn't fit is counted in it).
- **`attempt.requestChanges`** sends the `text` it's given, which the user saw and may have edited, and adds nothing
  to it. It follows `turn.send`'s rules: a run with origin `requestChanges`, or a queue entry while the thread is
  busy, held or over a spending limit. `refs` must be this attempt's findings and check runs, or its task's
  criteria (`NOT_FOUND`). They aren't kept. Refused: an empty text (`INVALID_PARAMS`), a thread that isn't open
  and a removed worktree (`INVALID_STATE`).
- Sending resolves nothing. The findings stay open, and what the agent did shows on the next Receipt, with which
  the attempt is `unreviewed` again, a kept one too.

### 5.4b Second opinions [M4.7]

An agent of another provider reads the changes a Receipt describes and says what it would fix. Capability
`secondOpinion`; the states are lifecycle.md §9.6.

```ts
interface ReviewRun {
  id: ReviewRunId; taskId: TaskId; attemptThreadId: ThreadId;
  receiptId: ReceiptId; tree: string;                      // the Receipt it read, and that Receipt's files
  provider: ProviderId; model: string; effort: string | null;
  account?: AccountId;                                     // absent: the user's own sign-in ("main")
  billing: AuthSource["billing"];                          // who pays, as the user was shown it
  status: "running" | "done" | "failed" | "cancelled";
  error?: string;                                          // failed: why, for the user
  summary?: string;                                        // what it says about the changes as a whole
  rawText?: string;                                        // what couldn't be read of its answer as findings, word for word
  refused: number;                                         // things it asked to do and was refused
  usage?: UsageAmount; startedAt: Iso; endedAt?: Iso;
}
```

- **Only `review.start` starts one, and only the user sends it.** Nothing in the engine starts, retries or
  repeats a review: not a failure, not a restart, not a new Receipt.
- **The reviewer** is any provider but `Receipt.provider` that is ready and has a `readOnly` permission mode.
  The engine picks that mode, whatever it's called there. Clients find reviewers the same way, from
  `ProviderInfo.capabilities`, never by name.
- **It can only read.** It runs in a throwaway copy of the Receipt's files, outside the attempt's checkout, takes
  no lease, and gets none of Mythra's agent tools. Whatever it asks for is denied and counted in `refused`; a
  question is told that nobody will answer. If a file in the copy changed all the same, the review is `failed`.
- **The author can't instruct its reviewer.** What an agent acts on by itself when it starts in a folder
  (`.claude`, `.codex`, `.cursor`, `.agents`, `.mcp.json`, `AGENTS.md`, `CLAUDE.md`) is in the copy as it was
  before the change. The diff still shows what the change does to those files.
- **What it's told:** the task's first message, the done criteria and where each stands on those files, each
  check's newest result on them, the reproduction checks before and after, and the diff with line numbers. The
  parts are bounded and say what they leave out. The author's own report isn't among them.
- **Billing.** `billing` is what the user was shown. If the sign-in bills something else by then, nothing
  starts (`BILLING_AMBIGUOUS`), and if the session itself reports something else, nothing is sent and the
  review is `failed`. Its usage counts against the attempt's thread as soon as the provider reports it, also
  when the review is cancelled, fails or is cut off by a crash. `attempt.totals` leaves it out: that's what
  the attempt itself took.
- **Its answer becomes findings** when the review ends `done` or `failed`: a JSON object with `summary` and
  `findings`, also inside a code fence, with prose around it, or cut off halfway. Each has `source: "review"`
  and the review's ID, and is an ordinary finding of the attempt from then on (§5.4a). `createdAt` keeps
  them in the order it listed them.
- **Nothing it wrote is lost.** An entry that can't be read, or a whole answer without a list, is kept word for
  word in `rawText` (up to 50,000 characters): show it with the review, as one note. Only a cancelled review
  keeps nothing.
- **The topic** has the newest 10 reviews per attempt. The findings of an older one stay, like all findings.

| Refused with | `details.state` | When |
| --- | --- | --- |
| `FORBIDDEN` | | an agent asks |
| `INVALID_STATE` | `child` | a sub-agent's thread: review the parent's |
| | `discarded` | the attempt was discarded |
| | `newReceipt` | `receiptId` isn't the attempt's newest any more |
| | `noChanges`, `noTree` | the Receipt lists no changed files, or its files aren't kept any more |
| | `reviewRunning` | this attempt has a review running already |
| | `sameProvider` | the reviewer is the provider that wrote the attempt |
| | `atLimit` | the sign-in has nothing left on its plan |
| `PROVIDER_UNAVAILABLE` | | the provider or that sign-in isn't ready |
| `CAPABILITY_UNSUPPORTED` | | it has no mode that only reads |
| `BILLING_AMBIGUOUS` | | who pays isn't what `billing` says |
| `SPENDING_LIMIT_REACHED` | | a reached spending limit pauses this attempt's paid runs |

`review.cancel` on a review that ended already answers `{}` and changes nothing.

### 5.5 Threads, turns, queue, requests, items

```ts
interface BindingInput { provider: ProviderId; model: string; effort?: string | null; permissionMode: string;
  account?: AccountId /* M3.38; absent: the provider's default account (a new thread) */ }
interface Binding extends Required<Omit<BindingInput, "account">> {
  accessLevel: AccessLevel; authFingerprint: string; billing: AuthSource["billing"];
  checkoutId: CheckoutId | null; checkoutIdentity: string | null; isolated: boolean;
  account?: AccountId;                                     // M3.38: the sign-in it runs on; absent: the user's own
}
interface Thread {
  id: ThreadId; rev: number; projectId: ProjectId; taskId: TaskId; label: string /* "A", "B", "A2" */; title: string;
  titleSource?: "placeholder" | "firstMessage" | "generated" | "user";  // M3.22: only "firstMessage" is replaced by
                                                           // a generated title; a rename sets "user"; absent = never regenerated
  binding: Binding;                                        // applies to the next send
  checkoutId: CheckoutId | null;
  lineage: { kind: "root" } | { kind: "sibling"; of: ThreadId } | { kind: "handoff"; from: ThreadId; snapshotId: SnapshotId | null /* null: no Git checkout */; briefingDigest: string /* of the briefing as sent */ }
         | { kind: "child"; parentThreadId: ThreadId; childTaskId: ChildTaskId };
  state: "open" | "handedOff" | "archived";
  removedAt?: Iso;                                         // bulk cleanup took it out of Mythra (§5.3b); state is "archived"
  review: "unreviewed" | "reviewed" | "kept" | "discarded"; keptCommit?: string; keptStale?: boolean;
  land?: LandRecord;                                       // the latest Land of the kept attempt (§5.6, §6 "Land") [M4.8]
  activity: ThreadActivity;                                // derived by the engine; lifecycle.md §11
  hold: DispatchHold | null;
  activeTurnId: TurnId | null; latestReceiptId: ReceiptId | null;
  providerSession?: { sessionId: string; runtimeGeneration: number; provider?: ProviderId /* absent before it was
                      recorded: the binding's */; account?: AccountId; briefing?: string /* what it started from, for every resume
                      */; idleClosedAt?: Iso /* its idle process ended; lifecycle.md §2.3 */;
                      allowed?: { permissionMode: string; grants: string[] } /* "for this session", in the adapter's
                      own terms; same section */ };  // never shown as identity;
                                                           // whose agent has the conversation. Resumes only on that
                                                           // provider, on the account it ran on (M3.38)
  carry?: AccountCarry;                                    // M3.38: moved to another account, no turn there yet
  createdAt: Iso; updatedAt: Iso;
}
// How the conversation reaches the other account (M3.38). "transcript": the provider's own session record
// is copied into that account's folder and resumed; "briefing": the new session starts from Hand off's
// briefing (M3.7), also the fallback when a copied transcript won't resume. The prompt cache starts over.
interface AccountCarry { from: AccountId; to: AccountId; via: "transcript" | "briefing"; briefing: string }
type ThreadActivity = "idle" | "queued" | "starting" | "running" | "stopping" | "waitingOnYou" | "held" | "unresolved" | "checking" | "waitingChildren";
interface DispatchHold { reason: "deliveryUnknown" | "engineRestart" | "checkoutQuarantined" | "providerUnavailable"; since: Iso; turnId?: TurnId }

interface FeedbackPassage { itemId: ItemId /* the reply it's from */; text: string /* 1 to 8,000 chars */ }  // §5.5c
interface TurnInput { text: string; attachments?: BlobRef[]; feedback?: FeedbackPassage[] /* ≤ 20 */; skills?: string[] /* explicit skill references */ }
type TurnStatus = "queued" | "starting" | "running" | "stopping" | "completed" | "failed" | "interrupted" | "cancelled" | "unresolved" | "abandoned";
type Delivery = "notSent" | "inFlight" /* internal; shown as "sending" */ | "accepted" | "unknown";
interface Turn {
  id: TurnId; rev: number; threadId: ThreadId; seq: number; input: TurnInput; binding: Binding;
  origin: "user" | "queue" | "handoff" | "requestChanges" | "delegated" /* a child's first send */ | "childWake" | "retry" | "runFind";
  retryOf?: TurnId; queueEntryId?: QueueEntryId;
  status: TurnStatus; delivery: Delivery; stopRequested: boolean;
  waitingFor?: "lease" | "provider" | "dispatchGate" | "agentSlot";      // only while queued
  endReason?: "completed" | "userStop" | "parentStop" | "forcedStop" | "providerError" | "processExited" | "engineLost" | "startTimeout" | "resolvedByUser" | "reconciled";
  error?: { kind: "usageLimit" | "auth" | "billingRefused" | "crash" | "protocol" | "startTimeout" | "unknown"; message: string; retryAt?: Iso };
  runtime: { generation: number; sessionId?: string; providerTurnId?: string };
  startSnapshotId?: SnapshotId; endSnapshotId?: SnapshotId; receiptId?: ReceiptId;
  usage?: UsageAmount; createdAt: Iso; startedAt?: Iso; endedAt?: Iso;
}
interface QueueEntry {
  id: QueueEntryId; rev: number; threadId: ThreadId; position: number; input: TurnInput;
  binding: Binding;                                        // captured at enqueue
  requires: { afterTurnId: TurnId | null; status: "completed" };
  state: "pending" | "held" | "dispatching" | "dispatched" | "removed";
  hold?: { reason: "contextChanged" | "priorTurnNotCompleted" | "spendingLimit" | "engineRestart" | "deliveryUnknown"; diff?: Partial<Record<keyof Binding, { queued: unknown; current: unknown }>>; budgetId?: string };
  allowOnce?: boolean; dispatchedTurnId?: TurnId;
  steer?: { turnId: TurnId };                              // while `queue.steer` delivers it into that turn (state `dispatching`)
  createdAt: Iso;
}

type RequestKind = "approval" | "question" | "childLaunch" | "runControl";
interface Request {
  id: RequestId; rev: number; threadId: ThreadId; turnId: TurnId; runtimeGeneration: number;
  kind: RequestKind; blocking: boolean;
  state: "open" | "claimed" | "answered" | "undelivered" | "expired";
  prompt:
    | { kind: "approval"; action: "command" | "fileChange" | "network" | "mcpTool" | "outsideCheckout" | "other"; title: string; detail?: string; command?: string; cwd?: string; paths?: string[] }
    | { kind: "question"; questions: { id: string; header?: string /* "Database" */; text: string; options?: { id: string; label: string; description?: string }[]; multiSelect: boolean; allowText: boolean }[] }
    | { kind: "childLaunch"; childTaskId: ChildTaskId; provider: ProviderId; model: string; effort?: string; billing: AuthSource["billing"]; billingLabel: string; priceHint?: string; budgetHeadroom?: { budgetId: string; remainingUsd: number }[]; isolation: "shared" | "worktree"; checkoutPath: string; access: AccessLevel; depth: number; taskPreview: string /* first 300 chars */ }
    | { kind: "runControl"; action: "start" | "stop" | "restart" | "save"; command?: string; name?: string; commandId?: RunCommandId;
        save?: RunCommandDraft[]; remove?: string[]; makeDefault?: string /* "save" only */ };
  options: { id: string; label: string; kind: "allow" | "allowSession" | "deny" | "other" }[];   // approval only
  claim?: { by: string; at: Iso; answer: RequestAnswer };   // by: a principal id, "agent:<parentThreadId>" or "engine"
  expiredReason?: "turnEnded" | "providerWithdrew" | "runtimeChanged" | "unsupportedDenied";
  // A sub-agent's request goes to its parent agent, never to the user (decisions/0006, lifecycle.md R9):
  // no Desk entry, notification or approval card. The child's transcript still shows it and who answered.
  routedTo?: { kind: "parentAgent"; parentThreadId: ThreadId };
  createdAt: Iso;
}
type RequestAnswer =
  | { kind: "approval"; optionId: string; feedback?: string }
  | { kind: "question"; answers: { questionId: string; optionIds: string[]; text?: string }[] }   // no answers: the user skipped it
  | { kind: "childLaunch"; approve: boolean }
  | { kind: "runControl"; approve: boolean; remember?: "thread" };

type ToolKind = "command" | "edit" | "read" | "search" | "web" | "mcp" | "subagent" | "mythra" | "other";
type Item = { id: ItemId; threadId: ThreadId; turnId: TurnId | null; seq: number; at: Iso } & (
  | { type: "user"; text: string; attachments: BlobRef[]; feedback?: FeedbackPassage[]; origin: Turn["origin"] }
  | { type: "assistant"; text: string; streaming: boolean }
  | { type: "reasoning"; text: string; streaming: boolean }
  | { type: "tool"; tool: ToolKind; status: "running" | "done" | "failed" | "cancelled"; title: string; summary?: string;
      command?: { cmd: string; cwd?: string; exitCode?: number }; outputId?: OutputId; paths?: string[]; childTaskId?: ChildTaskId }
  | { type: "request"; requestId: RequestId }
  | { type: "report"; report: AgentReport }
  | { type: "notice"; notice: "handoffIn" | "handoffOut" | "childResult" | "deliveryUnknown" | "checksDone" | "queueHeld" | "limitWarning" | "engineRestart" | "info" | "undo" | "redo" | "land" | "accountSwitch" /* M3.38 */ | "freshStart" /* the agent started without the conversation so far (product.md §2.12) */ | "snapshotFailed" /* a Git snapshot of the turn (`turnId`) failed: why, and what Undo can't do; once per turn */ | "runCommands" /* an agent changed the project's Run commands */; text: string; refs?: EntityRef[];
      lock?: string /* the Git lock file that stopped this, until git.removeLock takes it away */;
      unfinishedKeep?: { commit: string; parent: string; staged: string } /* a Keep whose index update is still to do, until attempt.finishKeep */;
      undo?: UndoRecord /* notice "undo" only (§5.6) */ }
  | { type: "visual"; title: string; kind: VisualKind; content?: string /* ≤ 16 KiB */; blob?: BlobRef /* exactly one of the two */;
      size: number /* bytes of the content */; height?: number /* preferred CSS px, 40–4000 */;
      update?: { of: ItemId /* the first version */; version: number /* ≥ 2 */; replaces: ItemId /* the one before */ } }     // §5.5a
  | { type: "image"; source: ImageSource; mime: ImageMime; blob: BlobRef; width?: number; height?: number;
      title?: string; alt?: string; caption?: string }                                                  // §5.5a
);
interface Draft { threadId: ThreadId; draftRev: number; text: string; attachments: BlobRef[]; feedback?: FeedbackPassage[]; updatedAt: Iso; updatedBy: string }
```

### 5.5a Visuals and images [A1] (decisions/0007)

Agents show Morgan charts, diagrams, HTML/CSS pages and pictures inside the conversation. Both kinds are
items of the turn that made them, stored with it, so they reach every client through the normal thread
snapshot and `item` deltas and survive reloads and restarts.

```ts
type VisualKind = "html" | "svg" | "mermaid" | "chart";
type ImageSource = "generated" | "screenshot" | "toolResult" | "file" | "attachment"; // attachment: the user's, after their message
type ImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";   // raster only; SVG is a visual
// A visual of kind "chart" holds a ChartSpec as JSON text: one value per label, pie/doughnut one series.
interface ChartSpec {
  type: "bar" | "line" | "area" | "pie" | "doughnut";
  labels: string[];                                        // ≤ 2000
  series: { name: string; values: (number | null)[] }[];   // 1–20, ≤ 20,000 values in all
  xLabel?: string; yLabel?: string; unit?: string; stacked?: boolean; horizontal?: boolean;
}
```

- **Where they come from.** `mythra_show` on `/mcp` (a title plus exactly one of `html`, `svg`, `mermaid`,
  `chart` or `imagePath`), and provider images: Claude's image blocks in tool results (CLAUDE-071), Codex's
  `imageView` and `imageGeneration` items (CODEX-052). Fenced `html`, `svg` and `mermaid` blocks in an
  assistant reply are not items: clients find them in the text (`apps/web/src/visuals/fenced.ts`) and render
  them through the same frame.
- **Attachments.** Images the user attaches (`blob.put`, at most 10 per message, 6 MiB each, checked by their
  bytes) travel as `TurnInput.attachments`. The engine re-reads each one's type and size from the stored file
  on `draft.set`, `turn.send`, `turn.steer`, `queue.edit`, `thread.create` and `chat.create`, refuses a provider without
  `capabilities.images` (`CAPABILITY_UNSUPPORTED`), and reads the bytes again before the send, so a missing
  file fails the turn as never sent. A draft, a queue entry and a turn each hold their attachments in
  `blob_refs`; the user's message is followed by one `image` item per attachment (source `attachment`, the
  same blob), which doesn't count toward the turn's visual budget. Claude gets base64 image blocks
  (CLAUDE-064), Codex `data:` URL image inputs (CODEX-053).
- **Storage.** Visual content up to 16 KiB rides in the item; larger content and every image is a blob
  (`<dataDir>/blobs`, content-addressed) referenced by its item in `blob_refs` in the same transaction, so
  blob GC keeps it exactly as long as the item. Clients read blobs with `blob.read`.
- **Limits** (`VISUAL_LIMITS` in `@mythra/protocol`): HTML and SVG 512 KiB, Mermaid 64 KiB, a chart 256 KiB
  and 20,000 values, an image 10 MiB; per turn 24 visuals and images and 40 MiB. `mythra_show` refuses an
  over-limit item with `visual_limit`; a provider image over a limit is skipped and the turn gets one
  `info` notice.
- **Pages that need the web.** `mythra_show` refuses HTML or SVG that asks for a script or stylesheet from the web
  (`refused`, naming the URLs), so the agent fixes it before the user sees it. Remote pictures don't stop it: the
  result's `notes` lists what won't load. Google Fonts links are ignored, because pages get the user's fonts. This
  only helps the agent; what keeps a page off the network is the frame's policy below.
- **Pictures from the project.** A page may name a PNG, JPEG, GIF, WebP or SVG file by its path, in `<img src>`,
  an SVG `<image>`, a CSS `url()` or an `<img>` in a script's string. The engine puts each one in the page as a
  `data:` URL before it stores it. The path is found under the same rules as `files.locate` (only inside the
  thread's checkout or project, links and junctions resolved, never a network share), and what it is comes from its
  bytes. Each picture can be 2 MiB, and a page 20 pictures and 5 MiB of them. One that isn't there, is too big or
  isn't a picture leaves a visible gap, and the result's `notes` says why. These bytes count toward the turn's
  40 MiB, not the page's own 512 KiB.
- **Charts in a page.** A page with `<script src="mythra:chart.js">` gets the build's own pinned Chart.js, inside the
  frame, in the app's colours and fonts. No other script address is ever honoured.
- **Updates.** `mythra_show` with `replaces: <itemId>` shows a newer version of a visual of the same thread. Every
  version is an item of its own with `update`, so older ones stay readable. Clients show the newest where the first
  was when both are in one turn. When a later turn updates it, the newest shows in that turn, and a line stays where
  it was.
- **The agent looks at its page.** `mythra_show` with `check: "current" | "light" | "dark"` asks the connected clients,
  with `visual.check`, to draw the page out of sight in the same frame. The first `visual.checked` is the answer: a
  PNG, the page's size, script errors and console messages, and what the network policy blocked. The tool result then
  carries the picture as an image block. With no client connected, or none that answers in time, the page is still
  shown and the result says there is no picture. Nothing of a check is stored.
- **Image paths** (`mythra_show.imagePath`, Codex `imageView`) are read only when their real path, every
  symlink and junction resolved, is inside the thread's checkout (or, for `mythra_show`, the engine's blob
  store). Anything else is `path_outside`. The engine trusts no name or MIME hint: the bytes must be PNG,
  JPEG, GIF or WebP, and width and height come from the header.
- **Rendering rules for every client.** A visual renders only inside an `<iframe sandbox="allow-scripts">`
  (never `allow-same-origin`, so its origin is opaque) under the frame policy: `default-src 'none'`,
  inline script and style only, `img-src data: blob:`, no connect, frames, workers, forms or base URL. The
  document starts with that policy as a meta tag. Mermaid and Chart.js run inside the frame from the
  pinned copies in the client build, never from a CDN. The user's Chat and Code fonts are in the document as
  `data:` URLs, which is all the policy's `font-src data:` allows. How the frame gets its document depends on the
  page that shows it:
  - **Where that page has a CSP of its own** (the desktop app), the frame must not be `srcdoc`, `blob:` or
    `data:`: those inherit the page's policy, and the app's allows no inline script but its own (quirk
    PLATFORM-032).
    The frame loads a fixed host page from an origin of its own instead: the shell's `mythra-frame`
    scheme, `http://mythra-frame.localhost` on Windows and `mythra-frame://localhost` on macOS, named
    by the global `__MYTHRA_FRAME_ORIGIN__`. Every response from that origin carries the frame policy plus
    `sandbox allow-scripts` as a header, so the page is sandboxed wherever it loads. The client posts
    `{ mythraFrameDocument }` to the frame when the host page loads. The host page takes one document,
    only from its parent, and writes it into itself, which keeps the header's policy and sandbox. The
    origin serves nothing else (quirk PLATFORM-033).
  - **Where the page has no CSP** (a plain browser, `pnpm dev:ui`), the document goes in as `srcdoc`, and
    its meta tag is the frame's policy.
  - **Links.** A page can't open anything. A link or `window.open` in it only posts `link` to the client, which hears
    it while the user is using that page (its frame has the focus and the browser reports a fresh click or key).
    The client then asks, showing the whole address: `http` and `https` go to `host.openUrl`, a file of the thread
    to `host.reveal`, and the engine checks both again. Every other scheme, an address with a name or password
    before its host, a network share and anything over 2,048 characters is refused. There is one question at a time,
    and after three refusals in a row a page isn't heard for a minute.
  - The showing page's own CSP limits `frame-src` to the frame origin, so a visual can't navigate its
    frame to the app's pages or the web.

  Images render as `<img>` from a `blob:` URL of the bytes, never by opening the bytes as a document.
  `apps/web/src/visuals/` builds the frame (`buildVisualFrame`), hands it its document (`host.ts`) and
  reads its messages (`readFrameMessage`): size, script errors, what the policy blocked, a blank page, controls to
  use, a button or field like those of Mythra's own requests (the client then keeps "Made by the agent, not a Mythra
  question" in view), a link to open, console messages during a check, and the mode it can be read in. The parent sends a frame only its document, a change of mode and a request for
  a snapshot. A script ahead of the agent's own (`prelude.ts`) does this, and gives the page an in-memory
  `localStorage`, which would otherwise throw in an opaque origin.

### 5.5b File mentions [A1] (decisions/0010, M3.29)

To point the agent at a file, a message mentions it: `@path`, or `@"path"` when the path has whitespace,
`/`-separated and relative to the folder the thread works in. The text is the whole record: no
`TurnInput` field, no draft field and no migration. The message goes to the provider as typed:

- **Claude** reads each mentioned file into the turn itself (CLAUDE-075). A message that starts with a
  path is sent composed (CLAUDE-013), which turns that off; there the model opens the files with its
  tools if it needs them.
- **Codex** gets the path in its one text input and opens the file itself. Its `mention` input names an
  app or a plugin, never a file (CODEX-061).

`files.search` finds the files to offer. With `threadId`, the folder the thread works in: its worktree,
the project folder, or a chat's own folder. With `projectId`, what a new thread of that project starts
with: for a Git project with a commit only the tracked files (it starts in a new worktree from HEAD), otherwise the
project folder's files. The chats project is refused (`INVALID_STATE`, `state: "chats"`): its folder
holds every chat's own folder, and a new chat's doesn't exist yet. So is a removed project or worktree.

- **Which files.** In Git, `git ls-files` with the repository's ignore rules: tracked files plus the
  untracked ones `.gitignore` doesn't exclude (only the tracked ones when listing that is slow).
  Elsewhere, a bounded walk that never follows a link or junction and skips version-control,
  dependency and build folders (`.git`, `node_modules`, `target`, ...). At most 50,000 files are read.
  More sets `truncated`.
- **Never outside the folder.** Git lists files through a junction and links by their own name
  (GIT-025), so every path returned was checked: its real path, every link and junction resolved, is a
  file inside the folder's real path. Paths are relative, with no `..` segment.
- **Order.** Best first: the file's own name matching what was typed (exactly, then as a prefix, then
  anywhere), then the path, then the letters in order. Then shorter paths first. An empty query lists
  the top-level files first.
- **Clients** ask again as the user types (a listing is kept for 10 s). They show the picker only when
  the engine reports `fileMentions`.

### 5.5c Feedback on a passage [A1] (decisions/0017, 18)

A message can quote passages of the agent's earlier replies: `TurnInput.feedback`, each with the reply's
item and the passage as text. The text is the record; the item only says where it came from, so the
engine doesn't check that it still exists. The draft holds them too, so they stay with the thread, and
the `user` item keeps them, so the conversation shows them again.

The core passes the passages to the adapter as they are. Every adapter sends the same words, made by
`messageText` in `provider-kit`, in the provider's one text input ahead of the user's own:

```text
Feedback on this part of your earlier reply:

> The header has a toggle.

Move it into the menu.
```

Several are numbered ("Feedback on these 2 parts of your earlier replies:", "Part 1:", "Part 2:"). They
are plain markdown, so nothing depends on a provider's own quoting. A handoff's list of queued messages
and an account move's stopped request carry them the same way.

- **Claude** gets a message with passages composed, unless the user's own text mentions a file, so an
  `@path` the agent wrote isn't read in (CLAUDE-075). A slash command can't carry them (CLAUDE-064).
- **Clients** offer it only when the engine reports `feedback`: an older one would drop the field.

### 5.5d File links [A1] (decisions/0019, G4)

A file an agent mentions in a reply is a link that shows it in its folder: selected in File Explorer, or
revealed in Finder. A folder opens there. Nothing is ever opened or run.

- **What's asked about.** Once a reply is finished, the client collects what reads like a path: a code span
  (`src/app.ts`, `src/app.ts:42`), a Markdown link to a local path, and an absolute path in the text. The
  position is dropped. URLs, package names (`@types/node`), versions, globs and home paths aren't asked about.
- **`files.locate`** answers which of them exist, in one query for all the replies on screen; the client
  keeps the answer per message. A relative path resolves against the thread's checkout, or against the
  project folder once the checkout was removed. A path counts only when its real path, every link and
  junction resolved, is a file or folder inside that checkout or the project folder (in a chat, only the
  chat's own folder). The rest are left out, without saying why. Network paths are never touched (PLATFORM-010).
- **`host.reveal`** checks the path again by the same rules before it shows it, so a client can't have
  anything else shown. With `projectId` it opens the project's folder (the project's ⋯ menu).
- **Agents** are told to name files as code, by path from their working folder (subagents.md §2.4).

### 5.5e Search in conversations [A1]

`messages.search` finds messages by their words: what the user wrote and what agents replied, in every project and
chat. Not reasoning, tool calls or output, what Mythra tells an agent (`childWake`), sub-agents' threads, or archived ones.

```ts
interface MessageMatch {
  threadId: ThreadId; projectId: ProjectId; threadTitle: string;   // with an attempt's letter
  itemId: ItemId; seq: number;                                     // seq: how far back to load to reach it
  role: "user" | "agent"; at: Iso;
  snippet: string;                                                 // one line around the match, without Markdown's marks
  marks: [number, number][];                                       // [start, end) of the matched words in it, UTF-16 units
}
```

- **The query is plain words.** Each has to be in the message, at least as the start of a word, whatever the case or
  accents. Words in double quotes, or joined by a sign (`foo_bar`), have to be side by side. Nothing in it is an error, and
  too little (one Latin letter) finds nothing.
- **Order.** By how often and how prominently the words are there (bm25); of about equal ones, the thread used last
  comes first. The newest 200 matches are ranked, at most 20 from a thread, and at most 3 from a thread are returned.
- **`more`** counts the matches not returned. For a phrase it's those seen so far, so at least that many.
- **`reading`**: conversations from before the engine could search are still being indexed, so older matches may be missing.
- **The index** (schema v18) only says which messages have a word. A message is added in the transaction that
  finishes it, never while it streams. Older history is read in the background, a batch at a time.

### 5.6 Receipts, diffs, handoff, land

```ts
interface Receipt {
  id: ReceiptId; threadId: ThreadId; taskId: TaskId; turnId: TurnId;
  outcome: "completed" | "interrupted" | "failed";
  snapshotId: SnapshotId; tree: string; baseSnapshotId: SnapshotId;
  stats: { files: number; insertions: number; deletions: number; binary: number };
  files: { path: string; status: "added" | "modified" | "deleted" | "renamed"; from?: string; insertions: number; deletions: number; binary: boolean }[];
  checkRunIds: CheckRunId[];                               // the checks' runs for this tree: queued after the turn, or a result it already had
  risks: RiskFlag[]; agentReport: AgentReport | null;
  nestedRepos?: string[];                                  // Git repositories inside the checkout (submodules too) that this turn changed: in no snapshot, so undo leaves them (PLATFORM-065)
  lastMessage?: { text: string; truncated: boolean };      // only without a report: the last thing the agent said, ≤ 16 KiB
  reproRunIds?: CheckRunId[];                              // [M4.4] each reproduction check's run on the task's base, then on `tree`
  usage?: UsageAmount; durationMs: number; provider: ProviderId; model: string;
  freshness?: Freshness;                                   // [M4.2] computed when served, never stored (§5.4)
  keepMessage?: string;                                    // Keep's draft: task title, blank line, report summary
  createdAt: Iso;
}
interface RiskFlag { kind: "testsDeleted" | "testsModified" | "testsSkipped" | "dependencyChanged" | "lockfileChanged" | "ciChanged" | "secretFileTouched" | "checkInputChanged" | "configChanged" | "filesDeleted" | "secretAdded" | "largeDiff" | "binaryChanged" | "outsideCheckoutWrite" | "reproScriptEdited"; paths: string[]; detail?: string }
// secretAdded names the file and the kind of credential in `detail`, never the value.
interface AgentReport { summary: string; verified: string[]; notVerified: string[]; risks: string[]; followUps: string[] }

type DiffScope = { kind: "cumulative" } | { kind: "turn"; turnId: TurnId } | { kind: "snapshots"; from: SnapshotId; to: SnapshotId } | { kind: "receipt"; receiptId: ReceiptId };
interface DiffSummary { from: { snapshotId: SnapshotId; tree: string }; to: { snapshotId: SnapshotId | "live"; tree: string }; files: Receipt["files"]; stats: Receipt["stats"] }
interface FileDiff { path: string; binary: boolean; truncated: boolean; oldMode?: string; newMode?: string;
  hunks: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: { t: " " | "+" | "-"; s: string }[] }[] }

interface HandoffPreview {                                 // a pure read: pins nothing
  previewId: string;                                       // the source's revision (latest run, queued messages); opaque
  sourceThreadId: ThreadId; sourceTree: string | null;     // the live working tree; null without a Git checkout
  briefing: string; briefingDigest: string;               // deterministic for the same inputs; ≤ 24 000 characters, cuts marked
  sections: { id: "request" | "criteria" | "progress" | "changes" | "checks" | "report" | "state" | "openQuestions" | "excerpts" | "snapshot"; title: string; included: boolean }[];
  target: { provider: ProviderId; model: string; billing: AuthSource["billing"]; authLabel: string };
  context: ContextPreview | null;                          // what the target agent will load; null when Relay can't say
  sourceBusy: boolean;                                     // an active turn or children: handoff.start is refused
  sameCheckoutAllowed: boolean;                            // false while busy or while another holder has the lease
  newWorktreeAllowed: boolean;                             // false while busy or without a Git checkout
}
type LandMode = "merge" /* "Merge into my branch" */ | "pr" /* "Push and open a pull request" */;  // [M4.8]
interface LandPreview {                                    // a pure read: pins nothing (§6 "Land")
  previewId: string;                                       // the attempt's HEAD, the kept commit, the target and its tip, the
                                                           // latest Land and the user's files in the way; land.start refuses
                                                           // (STALE_SOURCE) once any changed
  threadId: ThreadId; branch: string /* mythra/<slug> */; source: string /* the kept commit */;
  target: string | null;                                   // "my branch": `Task.baseBranch`, else the one checked out in the project folder; null when that's detached
  behind: number; ahead: number;                           // the target's commits the attempt lacks; the attempt's own
  patchStat: Receipt["stats"];                             // what the attempt changes since it and the target parted
  conflicts: string[];                                     // paths both change in ways Git can't merge: Land would stop
  checks: string[];                                        // the approved checks that run first, by name (none if untrusted)
  merge: LandChoice;
  pr: LandChoice & { repo: string | null /* owner/name */; remote: string | null; base: string | null /* the target's upstream */;
                     signIn?: true /* signing in to GitHub in Mythra makes it available */; via?: "mythra" | "gh" };
  blocked: string | null;                                  // why land.start is refused right now, in words
  dirty: string[];                                         // uncommitted paths in the attempt's folder, ≤ 20
  planTick?: PlanTickPreview;                              // [M5] what `tickPlan` would do now; absent when no plan item waits
                                                           // for its tick, and on a conflict
  mine?: LandOwnChanges;                                   // the user's own uncommitted changes in the project folder
}
interface LandOwnChanges {
  files: { path: string; kind: "edited" | "deleted" | "untracked" | "ignored" }[];  // those a merge updates too
  commit: LandChoice;                                      // unavailable when Git ignores one; setting aside always works
  others: { count: number; paths: string[] /* ≤ 20 */ };   // in other files: they stay as they are
}
type LandMine = { as: "commit"; message: string } | { as: "setAside" };
interface LandSetAside {
  stash: string; name: string /* in `git stash list` */; files: string[]; folder: string;
  state: "away" /* while the branch moves */ | "kept" /* couldn't go back: land.putBack */ | "marked" /* back, both versions marked */;
  why?: string;                                            // shown as is
}
interface LandChoice { available: boolean; reason: string | null /* shown as is; null when available */ }
interface LandRecord {                                     // Thread.land
  id: string; mode: LandMode; target: string; source: string /* the kept commit */;
  state: "checking" | "landing" | "prOpen" | "landed" | "conflict" | "checksFailed" | "prClosed" | "failed" | "interrupted";
  step: "checks" | "merge" | "push" | "pullRequest" | "baseUpdate" | "cleanup" | null;
  commit?: string;                                         // what lands: the source, or a merge of the target into it
  conflicts?: string[];                                    // on "conflict"
  checks?: { total: number; failed: string[] };
  push?: { remote: string; branch: string; state: "intent" | "pushed" | "unknown" };
  pr?: { state: "intent" | "open" | "merged" | "closed" | "unknown"; repo: string; base: string; url?: string; number?: number;
         merge?: { method: MergeMethod; state: "intent" | "unknown" } /* land.mergePullRequest, until GitHub answered */ };
  prWords?: string;                                        // a digest of the title and body Mythra gave it
  baseUpdate?: { state: "updated" | "upToDate" | "skipped"; detail: string };  // after the pull request merged
  inventory?: { removed: LandInventoryEntry[]; kept: LandInventoryEntry[] };   // the retention inventory
  tickPlan?: true;                                         // [M5] the user asked for the plan item's tick
  mine?: LandMine;                                         // what the user chose for their own changes in the way
  mineCommit?: { state: "intent" | "done"; commit: string; parent: string; staged: string; files: string[]; folder: string };
  setAside?: LandSetAside[];                               // still set aside, by this Land or an earlier one of the attempt
  error?: string;                                          // why it stopped, shown as is
  signIn?: true;                                           // on "failed": signing in to GitHub in Mythra is what's missing
  trust?: true;                                            // on "failed": trusting the project is what's missing (GIT-053)
  lock?: string;                                           // on "failed": the Git lock file in the way, until git.removeLock takes it away
  startedAt: Iso; updatedAt: Iso;
}
interface LandInventoryEntry {
  kind: "worktree" | "branch" | "remoteBranch" | "pullRequest" | "snapshots" | "transcript";
  label: string; detail: string /* where it is, or why it stayed */; bytes?: number;
}
interface UndoPreview {                                    // a pure read: pins nothing (§6 "Undo this turn")
  previewId: string;                                       // the thread's latest turn + the live tree and HEAD; opaque
  threadId: ThreadId; turnId: TurnId;
  files: UndoFile[];                                       // ≤ 200, edited ones first; totalFiles counts them all
  totalFiles: number; edited: number; staged: number;      // of totalFiles: also changed outside the turns / staged
  kept: string[]; totalKept: number;                       // changed since the turn started, not by this thread's turns: left alone
  laterTurns: number;                                      // the thread's later turns whose changes are undone too
  callsOff?: "merge" | "rebase" | "cherry-pick" | "revert"; // what these turns began in Git and didn't finish: undo calls it off (GIT-056)
  headMoved: boolean;                                      // commits made since stay (an unfinished rebase aside); undo changes files only
  blocked: "turn" | "checks" | "run" | "subagent" | "busy" | null;  // why turn.undo is refused right now
}
interface UndoFile { path: string; change: "restore" | "remove" | "revert"; edited: boolean; staged: boolean }
interface UndoRecord {                                     // on the undo notice, for Redo
  turnId: TurnId; backupSnapshotId: SnapshotId;            // the turn undone to; the tree just before the undo
  merge?: string;                                          // the merge, rebase... undo called off, a Git object, for Redo
  afterTree?: string;                                      // once done: the undone paths as undo left them
  receiptBefore?: { id: ReceiptId; review: Thread["review"] };  // the thread's Receipt before, when undo went back to an earlier one
  state: "running" | "done" | "failed" /* nothing changed */ | "partial" | "interrupted" | "redone";
}
type ReviewRef = { kind: "finding"; findingId: FindingId } /* [M4.5] */ | { kind: "diffLine"; path: string; line: number; side: "old" | "new"; comment: string }
               | { kind: "checkRun"; checkRunId: CheckRunId } | { kind: "criterion"; criterionId: CriterionId };
```

### 5.7 Children (linkage only)

`subagents.md` §3 owns the semantics (the `delegated_tasks` row, wakes, statuses). The wire entity mirrors that
row one to one, with camelCase values (`awaiting_launch_approval` ↔ `awaitingLaunchApproval`, etc.).

```ts
interface ChildTask {                                      // = one delegated_tasks row
  id: ChildTaskId;                                         // the id agent tools call `taskId`; format owned by subagents.md
  rev: number;
  parentThreadId: ThreadId; parentTurnId: TurnId; rootThreadId: ThreadId; depth: number;
  childThreadId: ThreadId;                                 // a follow-up reuses the same child thread
  followUpOf?: ChildTaskId;                                // set by mythra_thread_send; a terminal task never reopens
  title: string; role: "implementation" | "research" | "review" | "test" | "general";
  provider: ProviderId; model: string; effort?: string; executedModel?: string;
  isolation: "shared" | "worktree"; base?: { kind: "snapshot" | "head"; ref: string }; checkoutPath: string;
  access: AccessLevel; ceilingAtLaunch: AccessLevel;
  billing: { source: AuthSource["billing"]; label: string };
  launchApproval: "notRequired" | "pending" | "approved" | "denied"; launchRequestId?: RequestId;
  status: "awaitingLaunchApproval" | "queued" | "starting" | "running" | "waitingChildren" | "blocked"
        | "completed" | "failed" | "cancelled" | "interrupted" | "launchDenied";
  waitsForSlot?: "thread" | "machine";                     // only while queued: the limit on sub-agents at work that holds it back
  stopCause?: "toolCancel" | "userStop" | "cascade" | "parentGone" | "engineRestart" | "launchFailed";
  result?: { summary: string; source: "report" | "lastMessage" | "failure"; report?: AgentReport; receiptId?: ReceiptId; truncated: boolean };
  delivery: "none" | "pending" | "claimed" | "delivered" | "acknowledged" | "disposed";
  usage?: UsageAmount; createdAt: Iso; startedAt?: Iso; endedAt?: Iso;
}
```

Linkage rules: a child's `Thread.lineage = {kind:"child"}` and its `Task.parentChildTaskId` point back; the
parent's `thread` topic carries `childTask` upserts for all its children (direct and deeper, filtered by
`rootThreadId`); each child thread has its own `thread` topic; the `desk` topic nests child entries under the
parent via `DeskEntry.parentThreadId`. A **wake** (child results delivered to the parent) is an ordinary parent
`Turn` or steer with `origin: "childWake"`; held wakes appear as the parent's held `QueueEntry` and as a Desk
entry `childResultsHeld` with Deliver/Dismiss. Tool names, arguments and wait semantics are in `subagents.md`.

```ts
// Commands for held wakes [A1]
"child.deliverHeld": { args: { parentThreadId: ThreadId }; result: { turnId?: TurnId } };   // thread req send
"child.dismissHeld": { args: { parentThreadId: ThreadId }; result: {} };                    // thread req send
"child.approveAllFromRun": { args: { parentTurnId: TurnId }; result: { approved: number } }; // —    —   answer
```

### 5.7a Thread launches and follow-ups

`followups.md` owns the semantics. A launched thread is an ordinary root thread; only `ThreadLaunch` links it
to its launcher. Both entities are upserted on the launcher's and the launched thread's `thread` topics.

```ts
interface ThreadLaunch {                                   // = one thread_launches row
  id: LaunchId;                                            // lch_…
  projectId: ProjectId; launcherThreadId: ThreadId; launcherTurnId: TurnId;
  threadId: ThreadId;                                      // the launched thread
  chain: number;                                           // 1 when Morgan started the launcher
  followUpId?: FollowUpId; createdAt: Iso;
}
interface FollowUp {                                       // = one follow_ups row
  id: FollowUpId;                                          // fup_…
  rev: number; projectId: ProjectId;
  ownerThreadId: ThreadId; ownerTurnId: TurnId;            // the thread it wakes
  threadId: ThreadId;                                      // the thread it watches
  launchId?: LaunchId;
  when: "finished" | "afterDelay" | "checksPassed";
  afterTurnSeq?: number;                                   // finished: the first run whose end counts
  dueAt?: Iso;                                             // afterDelay
  note?: string;
  status: "waiting" | "fired" | "done" | "cancelled";
  cancelledBy?: "agent" | "user";
  firedAt?: Iso; firedLate?: true;                         // late: found during engine recovery; its wake was held
  outcome?: { threadState: Thread["state"]; activity: ThreadActivity; lastTurnStatus: TurnStatus | null;
              summary: string; source: "report" | "lastMessage" | "failure" | "none"; truncated: boolean };
  delivery: "none" | "pending" | "claimed" | "delivered" | "disposed";
  createdAt: Iso; endedAt?: Iso;
}
```

A follow-up's wake is the same parent wake as child results (`origin: "childWake"`); a held one is released
or dropped with `child.deliverHeld` / `child.dismissHeld`.

### 5.8 Run sessions, Run find, terminal, outputs

```ts
interface RunCommandDraft { name: string /* ≤ 60, unique whatever the case */; run: string /* one line */; beforeEachRun: string | null;
  cwd?: string /* relative to the checkout */; url?: string /* http(s): the page Open opens */ }
type RunCommand = RunCommandDraft & { id: RunCommandId };
interface RunConfig { projectId: ProjectId; commands: RunCommand[] /* ≤ 20; the first is the default */; updatedAt?: Iso }
interface RunFind {
  id: RunFindId; projectId: ProjectId; provider: ProviderId; model: string; billing: AuthSource["billing"];
  status: "finding" | "suggested" | "failed" | "dismissed";
  suggestion?: { run: string; beforeEachRun: string | null; cwd?: string; reason: string; confidence: "low" | "medium" | "high" };
  error?: string; createdAt: Iso;
}
interface RunSession {
  id: RunSessionId; rev: number; checkoutId: CheckoutId; threadId: ThreadId;
  startedBy: { kind: "user"; principal: string } | { kind: "agent"; turnId: TurnId };
  commandId?: RunCommandId; name?: string;                 // the saved command, by the name it had then
  url?: string;                                            // the page it serves: the command's own, else the first local one printed
  command: string; beforeEachRun: string | null; cwd: string;
  status: "awaitingApproval" | "preparing" | "running" | "stopping" | "exited" | "failed" | "lost";
  failedPhase?: "setup" | "spawn"; exitCode?: number; pid?: number;
  stopped?: boolean;                                       // someone stopped it: its exit code is no failure
  outputId: OutputId; links: DetectedLink[];               // most recent 50 detected
  startedAt?: Iso; endedAt?: Iso;
}
interface TerminalSession { id: TerminalId; threadId: ThreadId; checkoutId: CheckoutId | null; cwd: string; shell: string; cols: number; rows: number; status: "opening" | "open" | "exited" | "closed"; exitCode?: number; outputId: OutputId }
interface OutputInfo { id: OutputId; source: { kind: "runSession" | "terminal" | "checkRun" | "tool"; id: string }; size: number; retainedFrom: number /* oldest retained offset */; ended: boolean }
interface DetectedLink { kind: "url" | "file"; text: string; target: string /* url, or absolute path */; line?: number; column?: number; offset: number }
```

An output's text goes to a file under `outputs/<id>/` while it's written. Some minutes after it ended, upkeep
moves it: short texts into the database, long ones among the blobs, both compressed and once per digest.
`output.read` and the `output` topic answer the same either way.

Link detection is one scan in `packages/protocol` (`links.ts`): `packages/client` runs it for every output
view, and the engine for `RunSession.links` (so agents can read the URL). Activating a link calls `host.openUrl` or `host.openInEditor`.
File paths are resolved against the output's checkout; a path outside every known checkout/project must be
absolute and exist.

### 5.9 Usage and limits

```ts
interface UsageAmount { inputTokens: number; outputTokens: number; cachedInputTokens: number; reasoningTokens?: number; estimatedCostUsd: number | null /* null = unknown price */; billing: AuthSource["billing"] }
interface UsageQuery { range: "today" | "7d" | "30d" | "month" | { from: Iso; to: Iso }; groupBy: ("provider" | "model" | "project" | "thread" | "day")[]; filter?: { provider?: ProviderId; projectId?: ProjectId; threadId?: ThreadId } }
interface UsageRow { keys: Partial<Record<"provider" | "model" | "project" | "thread" | "day", string>>; amount: UsageAmount; turns: number }
// Sent again as records are priced, and at local midnight, once a client has opened the topic.
interface UsageSummary { today: UsageAmount; month: UsageAmount; byProvider: Record<ProviderId, UsageAmount>; pricingTableDate: string }
// Id: "<provider>:<window>", or "<provider>@<account>:<window>" for an extra account (M3.38). asOf: when
// usedPercent was last known (M3.37); reset: resetsAt passed, so usedPercent is 0 and asOf the reset time
// until the provider reports again (M3.37). account: the extra sign-in it belongs to; absent: the user's own.
interface ProviderLimit { provider: ProviderId; window: string /* "5h", "weekly", "weekly Fable" */; usedPercent: number | null; resetsAt?: Iso; asOf?: Iso; reset?: boolean; source: "provider"; account?: AccountId }
// Id: the provider. remainingUsd null = the last read failed (shown as unavailable, never a guess);
// bound says whether the key's own limit or the account's balance is the lower (M3.34); totalUsd is
// that bound's whole amount, so the UI can say "$4.25 left of $5.00" (M3.37).
interface ProviderCredits { provider: ProviderId; remainingUsd: number | null; totalUsd?: number; bound?: "key" | "account"; resets?: "daily" | "weekly" | "monthly"; readAt: Iso }
interface BudgetInput { id?: string; scope: "daily" | "monthly" | "thread"; threadId?: ThreadId; limitUsd: number | null /* null = off */ }
interface Budget extends BudgetInput { id: string; spentUsd: number; state: "off" | "ok" | "warning" | "reached"; periodStart: Iso; periodEnd?: Iso }
```

Spending applies only to `billing: "apiKey"` usage. `warning` at ≥80%, `reached` at ≥100% (lifecycle.md §4).

`ProviderCredits` (M3.34) exists for each provider whose `capabilities.credits` is true while its status is
`ready`. The engine reads it when `usage.refreshCredits` asks and after a turn on that provider ends, one
read at a time per provider; a failed read publishes `remainingUsd: null`, never the last number.

**Plan limits** (M3.37). The engine keeps each plan's last-known windows in its store (migration 12,
`provider_limits`, keyed by provider, window and the sign-in's fingerprint) and publishes them at once
on start, so a limit never goes blank while it is read again. It reads a plan again on start, on
`usage.refreshLimits` (Usage and Settings ask when they open), when billing switches back to the
sign-in, after a turn on that provider ends, and 30 s after a window's reset passes; at most once a
minute per sign-in (the read after a reset aside) and one read at a time per provider. A push merges
into the kept windows; a read replaces them; a failed read keeps them, `asOf` saying how old they are.
A reset that passes shows at once as `usedPercent: 0`, `reset: true`. Windows show only while the
provider bills that sign-in: under a key they are kept but hidden, and another account never sees them.
Each extra account (M3.38) is read from its own folder and kept and published apart; a push says which
folder it came from. The Usage page may add a provider's accounts together for display only (two
accounts make 200%); that never moves a thread.

**Usage history** (M3.35, decisions/0012, capability `usageHistory`). Every request the user's AI
providers logged on this computer (Claude Code's session logs and Codex's rollouts, read-only) plus
Mythra's own turns those logs don't hold, with an estimated API cost for every token kind. The engine
indexes the logs incrementally into its own store (migration 11) in a worker, off the UI path: counts,
model, time, folder and session only, never message text. A scan runs a few seconds after start, when
`usage.history` finds the index older than a minute, and a few seconds after a turn ends; it never
blocks a command and is stopped on shutdown. `usage.history` is a query; spending limits still count
only Mythra's API-key turns.

```ts
type UsageHistoryPreset = "today" | "7d" | "30d" | "90d" | "month" | "lastMonth" | "year" | "all";
interface UsageHistoryQuery {
  range: { preset: UsageHistoryPreset } | { from: string; to: string /* local days, both included */ };
  groupBy: "day" | "week" /* from Monday */ | "month";
  billing?: UsageHistoryBilling;                       // [M3.36] "all" when absent
  timeZone?: string;                                   // IANA; the engine's own when absent
}
type UsageHistoryBilling = "all" | "subscription" | "apiKey";
interface UsageHistoryTokens { input: number /* uncached */; output: number /* reasoning included */; cacheRead: number; cacheWrite: number; reasoning: number }
interface UsageHistoryAmount {
  requests: number; tokens: UsageHistoryTokens;
  cost: UsageHistoryTokens /* USD per kind; reasoning is inside output */;
  costUsd: number;                                     // the estimate; never includes unpriced tokens
  unpricedTokens: number;                              // models with no price: counted, not estimated
}
interface UsageHistoryBucket { key: string /* "2026-12-21", a month "2026-12" */; start: Iso; end: Iso; amount: UsageHistoryAmount; providers: { provider: ProviderId; amount: UsageHistoryAmount }[] }
interface UsageHistory {
  start: Iso; end: Iso; timeZone: string; groupBy: UsageHistoryQuery["groupBy"];
  billing: UsageHistoryBilling;                        // [M3.36] what every figure below covers
  total: UsageHistoryAmount;
  buckets: UsageHistoryBucket[];                       // every group in the range, empty ones included
  providers: { provider: ProviderId; amount: UsageHistoryAmount }[];
  models: { provider: ProviderId; model: string; label: string | null /* null = no price */; amount: UsageHistoryAmount }[];
  projects: { name: string | null; projectId: ProjectId | null; path: string | null; amount: UsageHistoryAmount }[];
  threads: { threadId: ThreadId | null /* null = outside Mythra */; amount: UsageHistoryAmount }[]; // [M3.36]
  accounts?: { provider: ProviderId; account: AccountId; amount: UsageHistoryAmount }[]; // [M3.38] by sign-in
  sources: { provider: ProviderId; record: "logs" | "mythra" | "none"; requests: number; since: Iso | null;
             outside?: "logged" | "plan" | "key" /* [M3.37] how its use outside Mythra is billed */ }[]; // whatever the billing
  pricingTableDate: string;
}
// Singleton on the usage topic (id "usageHistory"): how the scan of the logs is doing.
interface UsageHistoryStatus { state: "idle" | "scanning"; files: number; filesDone: number; requests: number; scannedAt: Iso | null; scanMs: number | null; error: string | null }
```

A range that would make more than 1,500 groups is `INVALID_PARAMS` (group by week or month instead);
`from` after `to` is too. Models and projects are sorted by estimate, then tokens. A project is the Mythra
project whose checkout holds the folder, else the folder's Git checkout (a worktree counts with its main
checkout). A Mythra turn whose provider session appears in the logs is counted from the logs only.

**Billing** (M3.36). Every request counts as either `apiKey` (billed by the token, money spent) or
`subscription` (covered by a plan; its cost is what it would be on a key), so the two add up to `all`.
A Mythra turn bills what its binding says: a plan is `subscription`, anything else (`apiKey`,
`cloud`, `unknown`) is `apiKey`, as `UsageSummary` counts spend. A logged request in a provider session
Mythra ran turns in takes the billing and thread of the latest turn that started at or before it
(the first turn, for one before them all); a Codex sub-agent's session counts with its root session
(M3.37, CODEX-066). A logged request outside Mythra counts as its logs say when they say who paid
(`outside: "logged"`: Claude Code logs the credential a session used, CLAUDE-079; a Codex rollout on
Mythra's key route is `apiKey`), `apiKey` for a provider that bills nothing but a key (OpenRouter,
decisions/0010, `outside: "key"`), else `subscription` (`outside: "plan"`: Codex's rollouts don't
say). `threads` groups by that same thread, null outside Mythra.

**Accounts** (M3.38). The scan also reads each extra account's folder (`<state>-accounts/<provider>/<id>`),
and a logged request counts for the account whose folder logged it. A request in a Mythra session
counts for the account its turn ran on (the binding's), whichever folder logged it, so a carried
transcript's copy counts once; any other request logged in two folders counts once, for the user's own.
`accounts` gives each sign-in's share; an account removed since shows by its id.

### 5.10 Desk, relay

```ts
interface DeskEntry {
  id: string; hostId: HostId; bucket: 1 | 2 | 3 | 4;       // needsYou, failedChecks, readyToReview, running
  kind: "question" | "approval" | "childLaunch" | "runControl" | "deliveryUnknown" | "queueHeld" | "checkoutQuarantined"
      | "spendingLimit" | "providerSignedOut" | "childResultsHeld" | "checksFailed" | "readyToReview" | "running"
      | "followUpWaiting"                                   // bucket 4: an otherwise idle thread's waiting follow-ups
      | "finished";                                         // work that ended and nobody has seen since: bucket 2 if it went wrong, else 3
  projectId: ProjectId; taskId?: TaskId; threadId?: ThreadId; parentThreadId?: ThreadId;
  title: string; detail: string; since: Iso;               // ordering: bucket, then since ascending. Title: "Fix the upload test · B" for an attempt after A
  refs: { requestId?: RequestId; receiptId?: ReceiptId; turnId?: TurnId; queueEntryId?: QueueEntryId; checkoutId?: CheckoutId; budgetId?: string };
  waitingOn?: { followUpId: FollowUpId; threadId: ThreadId; title: string; when: FollowUp["when"]; dueAt?: Iso }[];
                                                           // the thread's waiting follow-ups, on its first entry (followups.md §7)
  seen?: boolean;                                          // bucket 1: the user has looked at the thread since it came
  outcome?: FinishedWork["outcome"];                       // `finished` only
}
// A request with `routedTo` (a sub-agent's, answered by its parent agent) never makes a Desk entry, so it
// never reaches the shell's tray count or notifications either (decisions/0006).

// What just ended, for notifications (product.md §2.8). A run's end comes in several steps (its turn, its
// Receipt, each check), and its Desk entries come and go with them, so only the engine knows the last one.
// The announcement isn't stored; the thread keeps its last end until it's seen, for its `finished` entry
// (lifecycle.md §11). The engine may send the same id again: whoever tells it, tells an id once.
interface FinishedWork {
  id: string;                                              // the run's turn id; for checks started by hand, the id of the last run that ended
  projectId: ProjectId; threadId: ThreadId; title: string; at: Iso;
  outcome: "completed"                                     // its checks passed too, and no sub-agent whose result comes back is at work
         | "failed" | "interrupted"                        // at once, unless the user stopped it
         | "checksFailed"                                  // at the first check that fails
         | "checksPassed";                                 // checks started by hand; they can end in checksFailed too
  detail: string;                                          // "3 files changed", "1 of 2 checks failed", or what went wrong; may be empty
  receiptId?: ReceiptId;                                   // the Receipt that shows it; absent: the conversation does
}
interface RelayStatus {
  configured: boolean; helperPresent: boolean; deployedSkills: number; lastSync: { at: Iso; source: "state.json" | "syncNow" } | null;
  libraryPath?: string; defaultInvocation?: string; manualMode?: string;
  agents: Record<ProviderId, { enabled: boolean; skillsDir?: string; globalFilePath?: string }>;
  errors: string[];
}
interface ContextPreview {
  provider: ProviderId; isolated: boolean;
  layers: { kind: "globalInstructions" | "projectInstructions" | "localInstructions" | "injected"; path: string; origin: "native" | "injected"; bytes: number; digest: string; truncated: boolean }[];
  skills: { name: string; description: string; path: string; realPath: string; origin: "relay" | "user" | "project" | "builtin"; invocation: "auto" | "manual"; visibility: "native" | "injected" | "hidden"; duplicateOf?: string }[];
  injectedBytes: number;                                   // caps: 128 KiB per file, 256 KiB total
  problems: { kind: "duplicate" | "nameConflict" | "unreadable" | "overCap"; detail: string }[];
}
// What the thread's provider session was given when it opened (recorded in memory by the thread's
// actor; null after an engine restart until the next run), each layer compared with what the next
// run would get now. Schema: packages/protocol/src/entities/agent-context.ts.
type Change = "same" | "changed" | "added" | "removed";
interface AgentContext {
  threadId: ThreadId;
  session: { live: boolean; openedAt: Iso; generation: number; resumed: boolean;
    idleClosedAt?: Iso /* the engine closed it, as nothing used it (lifecycle.md §2.3) */ } | null;
  provider: ProviderId; model: string; effort: string | null; permissionMode: string; accessLevel: AccessLevel;
  isolated: boolean; cwd: string;
  bindingChanges: ("provider" | "model" | "effort" | "permissionMode" | "accessLevel" | "isolated" | "cwd")[];
  layers: { id: string; kind: "globalInstructions" | "projectInstructions" | "localInstructions" | "skillsIndex"
      | "skillPolicy" | "agentTools" | "subagentGuidance";
    source: { type: "file"; path: string; via: "user" | "relay" | "project" } | { type: "setting"; setting: "subagentGuidance" | "disabledSkills" } | { type: "mythra" };
    origin: "native" | "injected"; bytes: number; digest: string; truncated: boolean; text?: string; change: Change }[];
  skills: (ContextPreview["skills"][number] & { root: string; disabled: boolean; change: Change })[];
  mcpServers: { name: string; url: string; origin: "mythra"; alwaysLoad: string[]; change: Change }[];
  injectedBytes: number;
  problems: ContextPreview["problems"];
}
```

### 5.10b Disk use [M4.6]

What Mythra's own folders take, whether more fits the user's budget (`settings.worktrees.diskBudgetBytes`),
and safe cleanup. Capability `disk`.

```ts
interface DiskUsage {                                      // the `disk` topic
  worktrees: { count: number; bytes: number };
  copies: { bytes: number };                               // reproduction checks' and second opinions' copies; each goes when it ends
  snapshots: { bytes: number };                            // files only Mythra's snapshots keep in the projects' Git data
  unmeasured: number;                                      // worktrees nobody measured yet: the sizes are a lower bound
  atLeast: boolean;                                        // a folder was too big to count to its end: a lower bound too
  typical: { projectId: ProjectId; bytes: number }[];      // a worktree's usual size there: the median of those measured
  typicalBytes: number | null;                             // the same over every project
  freeBytes: number | null;                                // on the drive new worktrees go to
  measuring: boolean; measuredAt: Iso | null;
}
type DiskWork = "landed" | "handedOff" | "discarded" | "archived" | "kept" | "open";
interface DiskFolder {                                     // one worktree Mythra made
  checkoutId: CheckoutId; rev: number; threadId: ThreadId; projectId: ProjectId;
  title: string; subagent: boolean; path: string; branch: string | null; bytes: number | null;
  work: DiskWork;                                          // a sub-agent's: its thread's. Several threads: the least finished
  stays: string | null;                                    // why it can't go, as a sentence shown as it is
}
```

- **Nothing waits for a measurement.** The engine counts one folder at a time off its event loop, publishes after
  each, and keeps the sizes in its database, so a restart shows the last ones at once. While a client has the
  topic open it looks once a minute for what's due: a worktree again after 10 minutes if something happened in it
  and after a day anyway, a project's snapshots after an hour. `disk.measure` counts everything now.
- **A file shared with another place on the drive isn't counted** (a hard link, as pnpm makes from its store):
  removing the folder wouldn't free it. Links to folders are never followed.
- **The budget check** (`overDiskBudget` in `@mythra/protocol`, one for the engine and the clients) adds what
  the new worktrees should take, by their project's usual size, to what's used. Clients ask before
  `attempt.tryAnother` and `plan.dispatch`; the engine doesn't refuse those. It does refuse a sub-agent's new
  worktree (`disk_budget`, subagents.md §6), because nobody is there to ask.
- **`disk.clean`** removes worktrees by the rules of Land's cleanup (§6 "Land"): one with uncommitted changes or
  with work its status hides, or that something works in, stays; a branch with commits no other branch has is
  kept when its folder goes; Git removes only a folder with Mythra's marker. One whose folder was deleted by
  hand is recorded as gone, unless the folder around it isn't there either (a drive that isn't connected). Each goes under its own Git-op lease with a check of its revision,
  so a resend after a crash finds what's gone and goes on. A thread whose folder went says so, and nothing can
  be sent in it any more.

### 5.10c GitHub [A1]

Mythra's own sign-in to GitHub (M7.8 F7, decisions/0017), for everything Mythra does there: every fetch, push and
clone, new repositories, pull requests, and the identity for commits. Capability `github`; what's built on it is
`remotes` (§6 "Remotes") and Land's pull requests (§6 "Land").

```ts
interface GitHubStatus {                                   // the `github` topic
  state: "signedOut" | "waiting" | "signedIn";             // waiting: GitHub's page is open in the user's browser
  available: boolean;                                      // false in a build without Mythra's OAuth App
  account: { login: string; name: string | null } | null;  // while signed in
  problem: string | null;                                  // why the last sign-in didn't work, or ended by itself
  clone?: { name: string; step: "connecting" | "downloading" | "unpacking" | "files" | "largeFiles";
            percent: number | null };                      // the clone that runs (project.clone)
}
type MergeMethod = "merge" | "squash" | "rebase";
interface GitHubRepository { name: string /* owner/name */; private: boolean; description: string | null }
```

- **`github.signIn`** opens GitHub's page in the browser of the engine's computer and listens on 127.0.0.1 for it to come
  back (GIT-037), for up to 5 minutes. While one waits, it opens the same page again. INVALID_STATE when not
  `available`. **`github.cancelSignIn`** closes the listener.
- **The tokens** are in the OS keychain (`github-token`, under the build's identifier like the keys) and in
  the engine's memory. No status, event, receipt, log line or error has one. The engine renews them (GIT-038).
- **`github.signOut`** deletes them, then asks GitHub once to end the access token. That may fail unseen.
- **The scope is `repo workflow`**: `repo` is the smallest an OAuth App can use private repositories with, and without
  `workflow` GitHub refuses a push that changes a workflow file (GIT-040).
- **Git gets the token** for one command at a time, in that command's environment only (GIT-036, GIT-039). Not signed
  in, or refused, Git's own credentials are tried; when those don't get in either, the error says to sign in to GitHub in
  Mythra, and the UI shows the button.
- **The OAuth App's ID and secret** are built into the engine and never in the repository (`apps/desktop/README.md`).

### 5.10d The providers' programs and their updates [A1]

Settings › Updates shows the installed Claude Code and Codex and updates them the way the user installed them.
Capability `programUpdates`. `ProgramUpdates`, `ProgramUpdate` and `ProgramUpdateRun` are defined in
`packages/protocol/src/entities/program-updates.ts`. Mythra Code's own updates are the shell's
(decisions/0015), not this.

- **Which programs.** Those of the adapters that say how theirs was installed (`ProviderAdapter.updates`).
  Providers on one program share its row: OpenRouter runs on Codex.
- **Looking** reads files, runs `--version` and makes one GET for the newest version, on the release channel of
  that way of installing. Nothing about the user goes along. Opening the topic asks at most once an hour,
  `updates.check` always.

| Installed with | Updated with | Running agents |
| --- | --- | --- |
| Its own installer | `claude update`, `codex update` | `finish` |
| npm, globally | `npm install -g <package>@latest` (Claude Code: `@stable` on the stable channel) | `block` |
| Homebrew | `brew upgrade --cask <cask>` | `block` |
| WinGet | `winget upgrade --id <id> --exact` | `block` |
| pnpm, Bun, Volta, the ChatGPT app, a path the user set, or anything else | by hand; `note` says so | – |

- **`agents: "finish"`**: the new version installs beside the old one, so running turns go on. `updates.run`
  answers INVALID_STATE `agentsRunning` until `whileRunning` says the user knows. Afterwards every thread's
  next message opens a new session, on the new version.
- **`agents: "block"`**: the update replaces files, which Windows refuses while they run and which would pull
  the program from under an agent elsewhere. `agentsRunning` whatever `whileRunning` says. While it runs, idle
  sessions on the program are closed, and new ones, detections and limit reads wait for its end.
- **The update** is one child of the engine's, started through mythra-spawn, with 10 minutes at most. Its output's
  last 16 KB are in `run.log`, in memory only. It succeeded when a newer version answers `--version`, whatever the
  exit code said. The engine idles only after it, and stopping the engine ends it.
- **Afterwards** the engine detects every provider on the program again: version, abilities and models.
- **Never:** administrator rights (an install that needs them has no button, and `note` says what to run), signing
  in or out, or writing a provider's settings or credentials. What the program's own updater keeps for itself
  is its business (CLAUDE-083, CODEX-074).

### 5.11 Project instructions and agent config [A1]

`InstructionsOverview`, `InstructionsSyncStatus`, `AgentSettingsLayer`, `AgentPreset` and
`ResolvedAgentConfig` are defined in `packages/protocol/src/entities/project-config.ts`, and
`ProjectConfigFile` (the state and valid sections of `.mythra/project.json`) in
`packages/protocol/src/methods/agent-config.ts`; the Zod schemas are the reference. Shared settings
live in the project file, the user's own override per project and their presets in the engine
database (decisions/0004). `Project.defaultProvider` / `defaultModel` are the base of the personal
layer's `roles.main`; an explicit personal value wins.

**Access** (decisions/0018). The project file comes with the repository, so alone, or through the preset it
names, it only narrows `effective.access` below what the user's own preset gives, or `ask`. A looser level it
asks for is in `resolved.refusedAccess` and doesn't count; `projectConfig.setPersonal` with that `access`
accepts it. A `projectConfig.update` that chooses an access level, or a preset that brings one, is the user's
choice: a loose level is also written to their personal layer, and a strict one removes a loose one from it.

The limits in `effective.subagents` and `effective.followUps` (all but `defaultWhen` and `delayMinutes`) follow
the same rule, one by one, against the user's own preset or Mythra's defaults. What the file asks for beyond
that is in `resolved.refusedLimits`. The engine applies exactly these resolved limits.

### 5.12 Plans [M5]

A plan is a Markdown file of the project with checkbox items (product.md §2.23). `packages/plans` parses
it and finds items again; the engine adds the files, Git and the links. Nothing about a plan is stored but
`Task.planItem`: which item that is now, and how far its work got, is worked out on every read.

```ts
interface PlanFile { path: string /* from the project folder, "/"-separated */; title: string | null; items: number; checked: number }
interface PlanSection { title: string; level: number /* 1–6 */; path: string[] /* its headings, outermost first, without the document's title */;
  intro: string /* the first paragraph under it, on one line */ }
interface PlanItem {
  key: string;                                             // names the item in this revision: its ID when no other item has it
  id: string | null; parallel: boolean /* [P] */; tags: string[];
  checked: boolean; text: string;                          // Markdown on one line, without the ID, [P] and tags
  digest: string;                                          // of all it says, sub-items and notes too; not of which boxes are
                                                           // ticked or how it's wrapped
  section: number | null; parent: number | null;           // index in sections; index in items of the one it's nested in
  line: number;
}
interface PlanBoard {
  path: string; title: string | null; revision: string /* of the whole file */;
  sections: PlanSection[]; items: PlanItem[];
  links: PlanLink[];                                       // the latest first, at most one per item
  blocked: string | null;                                  // why nothing here can be sent (not a Git project, no commit yet), in words
}
interface PlanLink {                                       // an item and the task that does it
  taskId: TaskId; thread: Thread;                          // the attempt that landed, else the one that moved last
  state: "active" /* an agent has it */ | "landed" /* on the user's branch, not ticked */ | "done" /* ticked since */;
  item: string | null;                                     // its key now; null when the plan no longer has it
  id: string | null; text: string;                         // as it was sent
}
interface TaskPlanItem {                                   // Task.planItem
  path: string; revision: string; item: PlanAnchor;        // as it was sent
  settled?: { as: "ticked" | "left"; commit?: string /* absent when it was ticked already */; at: Iso };
}
interface PlanAnchor {                                     // what finds the item again after edits
  id?: string; text: string; digest: string; place: string /* its headings and parents, in words */;
  before?: string; after?: string; twins?: number;         // its neighbours' hashes; how many others said the same
}
interface PlanRefusal { key: string; reason: string /* shown as is */ }
interface PlanTickPreview {                                // a pure read: pins nothing
  previewId: string;                                       // covers everything below; plan.tick refuses (STALE_SOURCE) once it differs
  taskId: TaskId; path: string; branch: string | null;     // the branch the work landed on
  state: "ready" | "decision" | "choose" | "ticked" | "blocked";
  reasons: string[];                                       // shown as they are
  item: { key: string; id: string | null; text: string; line: number } | null;  // as the branch has it now
  was: string | null;                                      // what it said when it was sent, when that differs
  patch: string | null;                                    // the exact change, a unified diff; only on ready and decision
  choices: { key: string; id: string | null; text: string; line: number; checked: boolean }[];  // on choose
}
```

---

## 6. Behaviour notes that affect the wire

- **`turn.send` on an idle thread** creates a `Turn` in `queued`; on a thread with an active turn, a hold, or a
  non-empty queue it creates a `QueueEntry`. Both capture the `Binding` at that moment.
- **Paid sends while a budget is `reached`** (even on an idle thread) succeed as a `QueueEntry` in
  `held{reason:"spendingLimit"}`; they are not errors. `SPENDING_LIMIT_REACHED` is returned only by
  `runConfig.find` on API-key billing and in tool errors to agents (e.g. a rejected paid child launch).
- **`turn.stop`** always succeeds on a non-terminal turn; `latched: true` means the turn was still `starting` and
  the interrupt is sent as soon as the provider acknowledges the start.
- **`request.answer`** is the single atomic claim. The winner gets `{state:"claimed"}`; everyone else gets
  `REQUEST_ALREADY_CLAIMED` (or `REQUEST_EXPIRED`). Delivery to the provider is reported by the request's
  `answered` / `undelivered` state.
- **`attempt.keep`** commits the receipt's `tree`, not the live worktree: HEAD with every path the receipt
  changed (from its `baseSnapshotId`) set as `tree` has it. When the task started from a clean checkout that is
  `tree` exactly; changes that were already uncommitted before the task stay uncommitted. Requires no active
  turn, no running check and the checkout lease free (`THREAD_BUSY` / `LEASE_BUSY` otherwise; a `shared`
  sub-agent still at work keeps the thread's own group holding it, `THREAD_BUSY`, lifecycle.md I-L6), the
  receipt to be the thread's latest (`INVALID_STATE notLatest`) and `HEAD == receipt snapshot head` in every
  checkout (`INVALID_STATE headMoved`). It refuses while a merge, rebase, cherry-pick or revert there isn't finished, or
  conflicts are left (`INVALID_STATE unfinished`, GIT-054). It refuses when the live tree differs from the receipt's (`STALE_EVIDENCE`
  unless `acceptStale`). The commit runs no hooks, moves the branch by compare-and-set and is never pushed; a
  retry after a crash that finds the commit already made records it without committing again. It never
  makes an empty commit: a receipt with no changed files is refused (`INVALID_STATE nothingToKeep`), and
  when HEAD already holds the receipt's changes (the agent committed them) HEAD is recorded as kept.
  When Git refuses the index update after the commit (an `index.lock`), the attempt is kept, and its notice
  carries `unfinishedKeep` (and `lock`).
- **`attempt.finishKeep`** does that index update later, only when the user asks; `git.removeLock` never does it by
  itself. It takes the checkout's Git-op lease (`THREAD_BUSY` / `LEASE_BUSY`), and refuses with nothing changed when HEAD
  isn't the kept commit or one after it (`INVALID_STATE headMoved`). It sets the index entries of the commit's
  files, except those staged or committed again since (`left` counts them), and touches no file. Then
  `unfinishedKeep` goes from the notice. Doing it twice changes nothing; when the index is locked again the
  notice gets its `lock` back and the error is `GIT_FAILED`.
- **`checkout.remove`** removes a Mythra-created worktree only: refused while a turn, check, Run session or
  terminal is live (`THREAD_BUSY` / `LEASE_BUSY`) and, unless `discardUncommitted`, while it has uncommitted
  changes (`INVALID_STATE dirty`) or work its status hides (`GIT_FAILED`; Land's cleanup says which). Its branch is deleted only when every commit on it is on another branch;
  otherwise `branch.keptReason` says why it stayed. The checkout row stays with `removedAt`.
- **`cleanup.remove`** never deletes a user's folder and never stops work: see §5.3b.
- **`disk.clean`** never deletes uncommitted work, nor a folder Mythra didn't make: see §5.10b.
- **`handoff.preview`** lists the task's done criteria with where the source stands on each (M4.1): passed,
  signed off, fails, fails but accepted, or not proven yet. The new attempt inherits the criteria, never the
  verdicts. A source whose worktree was removed is refused (`INVALID_STATE checkoutRemoved`).
- **`handoff.start`** refuses while the source or its children run (`THREAD_BUSY`). It pins a `handoff`
  snapshot of the source checkout; if its tree differs from `sourceTree`, or the source has run or its queue
  changed since `previewId`, → `STALE_SOURCE`. The new thread joins the source's task (next label, `A2`),
  carries lineage `handoff`, and its first message is the briefing verbatim. `checkout:"same"` needs the
  writer lease free (`LEASE_BUSY` otherwise), transfers it to the new thread's turn atomically, sets the source
  `handedOff` and moves the source's queued messages out. The preview's briefing has them whole, in order, up to
  12,000 characters together, on top of the briefing's own 24,000; then it says how many are missing. The `handoffOut`
  notice says how many the briefing has in full, as it was sent (edits included), and gives the text of every other
  one. Attachments aren't carried over, and both say so. `checkout:"newWorktree"`
  restores the pinned snapshot, uncommitted edits included, into a new managed worktree and leaves the source
  open; without a commit there it's `INVALID_STATE` (`unborn`), and the preview says `newWorktreeAllowed: false`.
  Child threads can't be handed off (`INVALID_STATE`).
- **`attempt.tryAnother`** (capability `tryAnother`, M4.3) starts a sibling attempt at the source thread's task.
  Its `expectRev` is the **task's** revision, which the command always moves, so of two clicks one starts an
  attempt and the other gets `REVISION_CONFLICT`. The new thread has the next letter no attempt of the task ever
  had, lineage `sibling`, the task's title and its first message as it was sent, images and skills included.
  After the commit its worktree is restored to the task's base snapshot exactly, files that weren't
  committed then included; a restart in between makes it from the same snapshot, never from HEAD. The base is
  pinned, so nothing is read from the source's checkout, no lease is taken on it, and the source may still
  run. Criteria are the task's, so nothing is copied. A task everybody gave up on (`abandoned`) is open again.
  Refused: a project without Git (`NOT_GIT`), and `INVALID_STATE` for a sub-agent's thread (`child`), a task whose
  first attempt hasn't started (`noBase`), started before the repository had a commit (`unborn`) or has no message (`noRequest`), and a base whose files aren't kept
  any more (`baseGone`).
- **Reproduction checks** (capability `reproChecks`, M4.4; the runs are lifecycle.md §9.1 K11–K15).
  - **Saving one** needs `threadId` (`INVALID_PARAMS`): the check is for that thread's task, which
    `CheckDefinition.taskId` names, and runs for its attempts only. It approves the draft's command and the scripts
    that runs, listed with their digests in `pinnedFiles`; for a `package.json` that's only the scripts the
    command reaches. `scripts: "base"` (the default) takes each script as the task started with it, else as the
    project folder has it, else from this attempt. `"attempt"` takes this attempt's first, as its latest Receipt
    has it. `inputHashes` is empty. Refused: `PROJECT_UNTRUSTED`, `NOT_GIT`, and `INVALID_STATE` when there's no
    Receipt to take the attempt's scripts from (`noReceipt`), a script is over 1 MB (`scriptTooBig`), the check
    was saved as the other kind (its kind) or was made for another task (`otherTask`).
  - **Running.** Each Receipt starts what its task's approved reproduction checks still need and names those runs in
    `reproRunIds`. `checks.run` with a reproduction check's id runs it on the thread's latest Receipt, while a turn
    runs too, and names the new runs there in place of that check's earlier ones. Refused: `PROJECT_UNTRUSTED`,
    and `INVALID_STATE` when there's no Receipt yet (`noReceipt`), its files aren't kept (`noTree`) or another
    Receipt came in meanwhile (`newReceipt`). A run and its changes go to every attempt of the task, since they
    share the base's.
  - **Reading one.** The attempt fixed the problem when its run `passed`, the base's `failed` or `timedOut`, and
    `needsReview` is absent, whether or not it has `replacedScripts`. A base run is never a verdict on an attempt:
    it isn't counted in Desk entries, in a hand-off's briefing or in "checks passed".
- **Undo this turn** (`turn.undo`, decisions/0010) puts the thread's checkout files back as they were when a
  finished turn started, using the engine's own snapshots: it never commits or moves HEAD or the
  branch, and leaves Git's index as it is, unless a merge, rebase, cherry-pick or revert that one of the undone turns
  began is unfinished: that is called off (after a rebase HEAD is its branch again), and Redo brings it back (GIT-056;
  one begun before or outside the turns stays). Undoing an earlier turn undoes every later turn's changes too.
  Only paths the thread's own turns changed (start → end snapshot) go back; anything else that changed since
  (`kept`: a hand edit, another task's output) stays. A path that a turn changed and that was also changed
  outside the turns is undone too, and the preview marks it `edited`. Before touching a file it pins an
  `undo` snapshot of the live tree (the backup) and writes the `undo` notice (`state: "running"`), so a
  crash leaves a record (recovery marks it `interrupted`). Refused: a turn, check, Run session or sub-agent
  at work in the checkout (`THREAD_BUSY`; the thread's turn group holds the lease until its last sub-agent's
  turn ends, lifecycle.md I-L6), another thread's turn or another writer there (`LEASE_BUSY`), the thread
  ran or its files changed since `previewId` (`STALE_SOURCE`, `details.reason` `ran` or `files`), a turn not finished
  (`THREAD_BUSY`), no Git checkout (`NOT_GIT`; chats without a project have no snapshots, and turns there
  carry no `startSnapshotId`), and `INVALID_STATE` for a thread that isn't open, a sub-agent's thread
  (`child`: undo from the parent's thread), a turn without a start snapshot (`noSnapshot`), an unborn branch (`unborn`), nothing to change
  (`nothingToUndo`), a file changing mid-way (`filesChanged`) or a folder, link or ignored file in the way
  of a path (`inTheWay`); all of those change nothing. The thread then goes back to the Receipt of
  the last turn that isn't undone (`latestReceiptId`, unreviewed), so what's left can be kept; when the files
  are exactly the kept commit, its review is `kept` again and it can land. It stays on the latest Receipt after its
  first turn is undone, and when a commit since the earlier Receipt means that one couldn't be kept. Check results read as
  stale under the usual freshness rules. The agent isn't told; the conversation stays as it is. **`turn.redo`** takes the thread's last undo (`notLatest` otherwise) back to
  its backup while no turn has run since (`laterTurn`), refusing like `turn.undo` when busy and with
  `filesChanged` once a file undo changed was edited since, so Redo never overwrites newer edits, and with
  `cantRedo` when the merge (or rebase, cherry-pick, revert) the undo called off can't come back (HEAD moved, say). The undo
  notice becomes `redone`, a `redo` notice follows, and the thread returns to the Receipt from before the undo
  (`receiptBefore`) unless HEAD moved since.
- **Land** (`land.*`, capability `land`, decisions/0010, M4.8) takes a kept attempt in its own worktree to
  "my branch", the one its task started from (`LandPreview.target`): `merge` ("Merge into
  my branch") or `pr` ("Push and open a pull request", whose base is that branch's upstream on its GitHub
  remote). `land.preview` is a read that pins nothing; it shows both choices, each with the reason it
  can't run (`LandChoice.reason`), so no sign-in to GitHub, a remote that isn't GitHub or no remote
  at all makes only `pr` unavailable. With `pr.signIn`, signing in is what's missing and the UI offers it there.
  - **Claimed once.** `land.start` is one step of the thread's actor: it checks `expectRev` and `previewId`
    (`STALE_SOURCE` once the attempt, the kept commit, the target or its tip moved), takes the checkout's
    Git-op lease `land` by resolved path, records `Thread.land` as `checking` and answers `{landId}`; the
    job then runs in the background and `Thread.land` and `land` notices say how it went. The Land's id
    comes from the command's id, so a resend joins the same Land (§4.1), and a second click with a new id
    finds it running (`THREAD_BUSY`). Refused: a turn, checks, a running Land or the thread's sub-agents
    in the checkout (`THREAD_BUSY`; the turn group holds the lease until its last sub-agent's turn ends,
    lifecycle.md I-L6), another holder (`LEASE_BUSY`), `CHECKOUT_QUARANTINED`, `NOT_GIT`, and
    `INVALID_STATE` for a thread that isn't open, a sub-agent's thread (`child`), an attempt in the project
    folder (`notWorktree`; Keep already put it on the branch), a removed worktree (`checkoutRemoved`), an
    attempt not kept (`notKept`), commits after Keep or uncommitted files in its worktree (`notLandable`), nothing to
    merge (`upToDate`), `pr` unavailable (`prUnavailable`, with the reason) and a pull request already
    open for this kept commit (`prOpen`).
  - **Uncommitted files in the attempt's worktree.** It can start with the user's own (a follow-up or a hand-off
    from a folder with some), and Keep leaves those uncommitted. Land never commits, stashes or moves them.
    `LandPreview.blocked` names them and the folder and says to stash them there, not to commit them, since a
    commit after Keep doesn't land either; `dirty` lists up to 20. The dialog's **Look again** asks for the preview again.
  - **Merge.** The merge is planned in memory (`git merge-tree --write-tree`). A conflict ends it
    `conflict` with the paths, and nothing has changed: no ref, index or file moved in either folder.
    When the target has commits the attempt lacks, the merge of the target into the attempt is committed
    (`commit-tree`) and the attempt's branch fast-forwards to it; `Thread.keptCommit` follows, so a Land that
    stops after this can be started again. The project's approved checks then run
    on exactly that tree (`step: "checks"`); one that doesn't pass ends it `checksFailed` with nothing
    landed, and checks that were stopped end it `interrupted`. Then the target fast-forwards: in the folder
    where it's checked out (Land takes that checkout's Git-op lease too, so it's refused while a turn
    works there; local changes made in the way meanwhile, or the branch moving, end it `failed` with nothing
    changed), or by compare-and-set `update-ref` when no folder has it. Never a reset or a non-fast-forward
    move. Then cleanup, and `landed`.
  - **The user's own changes** (GIT-048 to GIT-050). `LandPreview.mine` has the uncommitted changes in the
    project folder: `files` are those in paths the merge updates, or would have to write over (untracked and
    ignored files, a file where a folder goes). While there are any, `land.start` for `merge` needs `mine`
    (`changesInTheWay` otherwise), so nothing is asked after the checks. A merge, cherry-pick or revert half
    done there, or another repository in the way, makes `merge` unavailable.
    - `commit` commits those files, as they are on disk, on the target before the merge is planned, so the
      checks run on it too. No hook runs, and the identity is the user's (GIT-018). `mineCommit` is recorded
      `intent` before the branch moves. The merge can then conflict: it ends `conflict`, and the commit stays.
      Refused when Git ignores one of the files (`commitUnavailable`).
    - `setAside` stashes those files (Git's own stash format, with a name) once the checks passed, right
      before the target moves, and puts them back right after, whether it moved or not. `setAside` is recorded
      `away` before anything changes, the stash is on the list before a file changes, and it's dropped only
      once every file is back. When HEAD now has other changes to the same lines, or a file was edited since,
      nothing is written: the stash stays, the record says `kept` and why, and the notice names the stash.
    - `land.putBack` tries again when asked, under the folder's Git-op lease. Files changed on both sides get
      both versions, marked, the record says `marked` and the stash stays. With a newer edit in one of them it's
      refused (`changed`) and nothing is written. `nothingSetAside` when there's none.
  - **Pull request.** The remote base is fetched into a private ref and planned, merged and checked the
    same way. The push runs once, with an exact lease (`--force-with-lease=<branch>:<expected oid>`), after
    its intent is committed; a rejection ends it `failed` with nothing pushed, and a push that didn't
    finish is recorded `unknown`. An open pull request for the branch is reused; otherwise the intent is
    committed and it's opened, asked once (GIT-026). GitHub's "already exists" returns that pull request; a
    timeout is recorded `unknown`. It ends `prOpen`. One that was open already gets the new commit's title and body,
    unless someone changed the ones Mythra gave it (`prWords`).
  - **A pull request an earlier Land left open** stays in `Thread.land.pr` when the attempt is landed again, either way,
    until this Land finds it or opens its own. When this one stops before that, its state says why and `pr` is still
    `open`. `land.refresh` then makes it `prOpen` if this Land's commits were pushed. If the pull request was
    merged or closed, `pr` goes, a notice says so, and nothing counts as landed: it didn't have this commit.
  - **Who is asked.** GitHub's REST API, with Mythra's sign-in. The `gh` on PATH is used only when Mythra isn't signed in or
    its account can't get at that repository; its prompts and update checks are off and every call has a limit.
    Mythra never signs gh in and never changes gh's or Git's config.
  - **`land.mergePullRequest`** merges the open pull request on GitHub once the user confirmed. `land.pullRequest`
    says first whether it can be merged (`blocked`), what GitHub warns about, the commit (`head`) and the ways the
    repository allows, GitHub's default for the account first. `pr.merge` is recorded `intent`, then GitHub is asked once
    to merge exactly `head` (GIT-043). A refusal is `INVALID_STATE` with GitHub's reason and nothing changed. No answer
    is `unknown`. Once it's merged, everything goes on as below, as if it had been merged on GitHub's page.
  - **`land.refresh`** looks again when the user comes back to the thread or asks; the engine never polls
    and the UI never infers it. It reads first (`ls-remote`, and the pull request), and a push or pull
    request recorded `intent` or `unknown` is only ever looked up, never redone: one that didn't happen
    says so and Land can start again. A closed pull request ends `prClosed`. A merged one is claimed again
    (`landing`, `step: "baseUpdate"`, so a second refresh finds it running): the base is fetched and the
    local target fast-forwards to it (never a reset; `baseUpdate.state` `skipped`, with the reason, when the
    local branch has its own commits, is gone or its folder is busy), then cleanup, and `landed`.
  - **Cleanup and the retention inventory.** The worktree and its branch are removed only when nothing in
    it is uncommitted, its status hides no work that would go with it (commits on a detached HEAD that no
    branch or tag has, another worktree inside it, submodules), the branch's work is on the target (an
    ancestor, or there by rebase or squash, which `git cherry` and a tree comparison find), Land holds the checkout's Git-op lease (so no turn,
    sub-agent, check or other Git op), no Run session or terminal is open there and no message waits to run
    there. Otherwise both stay. `Thread.land.inventory` lists what was removed (with the bytes freed) and
    what was kept and why: a worktree or branch that had to stay, the remote branch and the pull request
    (Mythra never deletes either), the thread's snapshots and the thread with its transcript.
  - **Restart.** A Land still `checking` or `landing` when the engine stopped is settled at the next
    start (lifecycle.md §10.4), with its leases freed and by what Git says: files that had moved without
    their branch go back, a merge the target already has is `landed` (its worktree kept, and the
    inventory says why), and any other Land is `interrupted`. A push or pull request it had only started
    becomes `unknown`. Nothing is retried.
- **Remotes** (capability `remotes`): a project's repository on GitHub, or any other remote. Nothing is pushed unless
  the user asks for that push, and every write is asked once.
  - **`git.remote`** asks the remote, now, how the project folder's branch compares with the one it goes to. It
    moves no branch and writes no config. A remote that couldn't be asked is an answer too (`problem`, `signIn`).

    ```ts
    interface RemoteStatus {
      branch: string | null; commit: string | null;          // null on no branch, or without a commit
      remote: string | null; remoteBranch: string | null;    // null without a remote
      repo: string | null /* owner/name on GitHub */; url: string | null /* its page */;
      tip: string | null;                                    // the remote branch's; null when it isn't there yet
      ahead: number; behind: number;
      problem: string | null; signIn: boolean;               // why it couldn't be asked, and that signing in is what's missing
      trust?: true;                                          // trusting the project is what's missing (GIT-053)
    }
    interface PullRequestInfo {                              // land.pullRequest
      state: "open" | "merged" | "closed"; number: number; title: string; repo: string; base: string; head: string;
      methods: MergeMethod[]; blocked: string | null; warning: string | null;
    }
    ```
  - **`git.push`** sends exactly `commit` to the remote branch if that is still at `tip`, both as `git.remote` said
    (GIT-015), its Git LFS files first (GIT-041). Never forced. `STALE_SOURCE` when the branch here moved, `rejected`
    when the remote did; both push nothing. A resend after a lost answer finds the commit there: `pushed`.
  - **`project.publish`** makes a repository for a project without one on GitHub, adds it as `origin` (or `github` when
    that's taken) and pushes the checked-out branch. Refused without a commit (`noCommit`; `project.setUpGit` makes one),
    on no branch (`detached`), and when a remote is on GitHub already (`onGitHub`). What became of it is a
    `ProjectGitHub`, as for `project.create`.
  - **`project.clone`** clones into a new folder and adopts it like `project.add`. It's a repository already, so
    nothing is set up in it; an empty one gets its first commit through `project.setUpGit`. One at a time; the `github`
    topic says how far it is, and `github.cancelClone` stops it. When it fails or is stopped the folder goes again
    (PLATFORM-096). `problem` is set when only its Git LFS files are missing (GIT-042).
- **Plans** (`plan.*`, capability `plans`, M5, product.md §2.23). The file is the user's: everything here
  reads it, except `plan.tick` and Land's `tickPlan`.
  - **Reading.** `plan.list` looks at the project's `.md` and `.markdown` files (Git's own list, or a walk
    without Git) and returns those with checkbox items, `PLAN.md` first. `plan.read` gives the file as the
    project folder has it, uncommitted edits included. A path must resolve, links and junctions followed,
    to a Markdown file inside the project folder: `NOT_FOUND`, `TOO_LARGE` (over 1 MiB) or
    `INVALID_PARAMS` (outside, not Markdown, not UTF-8) otherwise. The chats project has none
    (`INVALID_STATE chat`). No topic carries a plan: a client reads again after its own commands, when
    threads change and when its window comes back to the front.
  - **Which item is which.** The same ID with the same words is the same item, wherever it is now. Repeats
    are told apart by where they are, what's under them and what they're next to. Otherwise it's the item
    with its words under another ID, or with its ID and other words; one without an ID that was edited in
    place is itself while it still has a neighbour it had and about half its words. When several fit, a
    link shows the likeliest and a tick asks (`choose`).
  - **`plan.dispatch`** starts its items in one transaction of the global lane: for each, a task, a thread
    and a new managed worktree, all from one commit, the newest of the project folder's branch (as `thread.create`). So a resend, a second click or a
    crash never starts an item twice, or half of a batch. There, each item is checked against the plan and
    the links as they are now. One that is gone, says something else than its `digest`, is ticked, is with
    an agent, has landed work to settle, is part of such an item or of one being sent, or holds one an
    agent has, is `refused` with why; the others start. When none can, the command fails
    (`INVALID_STATE refused`), as it does without Git (`notGit`) or without a commit (`unborn`). What an
    item asks for is pinned with `criteria.pin` after the commit, as the principal that sent it.
  - **`plan.tickPreview`** reads the plan from the branch the work landed on (`Thread.land.target`), never
    from a folder, and finds the item in it. `ready`: exactly what was sent, still open. `decision`: it can
    be ticked, and `reasons` says what to look at first: another ID, other words, other notes, another
    place, open sub-items that are ticked with it, that the user picked it, or that it landed by pull
    request (the tick is then a local commit the remote doesn't have). `choose`: ask again with `item`.
    `blocked`: nothing landed, left open, the branch gone or without the work, the plan or the item not on
    it, the plan changed but not committed in the folder that branch is checked out in, or another writer
    there.
  - **`plan.tick`** works the preview out again: `STALE_SOURCE` when it isn't `previewId`'s, `INVALID_STATE`
    on `blocked`, on `choose`, and on a `decision` without `accept`. Then it takes that folder's Git-op
    lease `tick`, makes one commit on the branch that changes the boxes and not another byte of the file
    ("Tick M5.1 in PLAN.md"), and moves the branch the way Land's merge does: by compare-and-set, its
    folder following. The task is settled with a notice in the thread. A crash once the branch has moved leaves
    the item ticked in Git: the next preview says `ticked`, and ticking then only records it
    (`commit: null`). One before that is undone at the next start (lifecycle.md §10.4). Nothing is pushed.
  - **`plan.leaveOpen`** settles the item as `left`, writes no file and frees it to be sent again. Before
    anything landed it's refused (`INVALID_STATE notLanded`), and so is settling twice (`settled`).
  - **With Land.** `LandPreview.planTick` is that preview for the tree the target would have. With
    `tickPlan`, a merge ticks the item right after the target moved, while Land still holds that folder
    (or takes it, if the target had the work already), and only when the preview is `ready` then.
    Otherwise nothing is written and a notice says why; the Land ends `landed` either way. `mode: "pr"`
    ignores `tickPlan`.
- **Agent-initiated Run** (via `/mcp`: `mythra_run_start`, `mythra_run_stop`, and `mythra_run_commands` when it
  changes something) raises a `runControl` request unless the turn's access is `full`. A `remember:"thread"`
  grant covers starting and stopping, never saving (lifecycle.md I-S4). No session exists until it's approved.
- **Credentials, Keep, Land, settings, voice key, projects and checks** require scope `host`, which only the
  local principal has among connections.
- **The `agent` principal** is never a connection's principal. The engine uses it when an agent's `/mcp`
  tool call goes through the command bus (`mythra_run_*`, `mythra_checks_*`): `agent:<threadId>`, scopes
  `view`, `host` and `stop` (never `answer` or `send`), and `agent: { threadId, turnId }` naming the run
  that made the call. Only those fixed tool handlers build it, so it never reaches Keep, Land, settings or
  credentials. Features use `kind === "agent"` to apply agent rules, such as the Run approval above.
- **`mythra_show`** needs the caller's running turn (`parent_not_active` otherwise) and attaches a visual
  or image item to it (§5.5a). Errors: `visual_limit` (an item or the turn's budget), `path_outside`,
  `not_found` (no such file, or no such visual to replace), `refused` (not a raster image). It is always loaded, at every depth.
- **`mythra_ask`** asks whoever answers this thread's requests: the user, or a sub-agent's parent
  agent. Only sessions whose provider says `mythraAsk` are offered it. It takes 1 to 4 questions, each with
  up to 8 options and always room for a typed answer, and opens an ordinary `question` request on the
  caller's running turn, at every access level. The engine takes the answer itself; no provider sees it. A
  call waits up to 45 seconds and then says `waiting` with the `requestId` to call again with (CURSOR-027);
  other results are `answered`, `skipped` and `closed` (the turn ended). Errors: `parent_not_active`,
  `not_found` (not a question of this thread's).
- **The one `answer` an agent principal gets** is `mythra_request_answer` (decisions/0006): scope `answer`
  only, for `request.answer` on a request whose `routedTo.parentThreadId` is the principal's own thread.
  Any other request is `NOT_FOUND` to it. The engine also requires `agent.turnId` to be that thread's
  running turn, and refuses an answer above the thread's own access (`FORBIDDEN`). It goes through the same
  claim-once compare-and-set as the UI (lifecycle.md R10).
