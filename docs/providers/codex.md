# Codex quirks (CODEX-)

Harvested in M0.7 from Mythra Code 1.x before any 2.0 Codex code exists. 2.0 talks to
`codex app-server` over stdio with generated TS bindings, runs with the **user's own `CODEX_HOME`** by
default, and has an **Isolated** switch that gives Codex a private home. Entries say where that choice
changes a quirk.

Sources:

- **1.x** is `m17h/Mythra-Code` at `a50aedc` (Release 1.37.3, 2026-12-18). Paths are relative to that
  repository. `lib.rs` means `src-tauri/src/lib.rs`. Commit hashes refer to its history.
- **T3** is `pingdotgg/t3code` at `f04f0d90` (2026-12-19). Paths are relative to `apps/server/src`.
- The installed Codex on the PC is `codex-cli 0.177.1`. 1.x's tested floor was 0.145 and its newest
  evidence is from 0.172. "Last known versions" names the newest version each entry was actually seen
  on.

Code that handles one of these cites it as `// quirk: CODEX-NNN`.

Citations: enforced (since M2.1-M2.3 landed `packages/provider-codex`). A `deferred` status means the
adapter doesn't use the feature the quirk is about yet; the entry says what brings it back.

## Recordings

`packages/provider-codex/fixtures/codex/` holds what the installed Codex 0.177.1 read and wrote on
the PC. `parser.test.ts` replays every turn in it, and the contract suite runs on the recordings
through a fake app-server that gives Codex's own answers back. There are two sources:

- **The user's own ChatGPT sign-in** (`scripts/record-fixtures.ts`, paid and opt-in): `login` (the
  handshake, the models and the plan limits; costs nothing), `plain`, `approval`, `interrupt` and
  `steer`, each from `initialize` on, and the older `askfirst` and `sandboxcwd`, from `thread/start`
  on. The script leaves the user's Codex home as it was: threads are ephemeral (CODEX-067), its
  throwaway repo is trusted on the command line (CODEX-048), and it stops at the first change to
  `config.toml` or `auth.json`.
- **A stand-in on this PC** (`scripts/record-loopback.ts`, free and offline): the same Codex in a
  throwaway home, signed in with a decoy ChatGPT login of a real one's size. `resume`, `question`,
  `mcptools`, `asktools`, `allowed` (recorded with 0.180.0), `readsonly`, `usagelimit`, `crash` and
  `windowslogin.json`. These show how
  Codex itself behaves, not how OpenAI's servers do.

Before a recording is saved, folders, ids, account and host names, how much of the plan is used and
the user's MCP servers are replaced (`tidy` in `scripts/lib/recording.ts`). `recordings.test.ts`
fails when one holds a path, an address, a token or an id that isn't a stand-in.

## What each Access level allows

Mythra maps its four levels to a Codex approval policy and sandbox. Every `turn/start` sends both,
with the thread's own folder as `cwd`, so a turn never runs where the app-server started (CODEX-032,
CODEX-057). The adapter reports each mode's `enforcement` (`osSandbox` for Read only and Edit files,
`approvalOnly` for Ask first, `none` for Full access), and the composer's Access picker words its
note from that, never from the provider's name.

- **Read only** (`approvalPolicy: never`, `readOnly` sandbox): commands run in Codex's OS sandbox.
  They can read most of the disk and write nowhere, not even in the checkout or the temp folder.
- **Ask first** (`untrusted`, `dangerFullAccess`): no sandbox, like Claude Code's Ask first
  (decisions/0009). Codex asks before each edit, inside the project too, and before each command
  its rules don't allow. On Windows with 0.177.1 that included a plain `Get-Content`, so reads ask
  too. What the user allows runs with their account's full access, inside or outside the project,
  network included (CODEX-060).
- **Edit files** (`on-request`, `workspaceWrite`): edits and commands run in the sandbox without
  asking. Codex asks when it wants to run something outside it.
- **Full access** (`never`, `dangerFullAccess`): no sandbox and no asking. A command can do anything
  the user's account can.

The sandbox is for commands and edits. The user's own MCP tools (their servers', their plugins' and
ChatGPT's apps') run outside it, so each level says for itself what happens to them:

- **Ask first** asks before each use, whatever a tool says about itself (CODEX-072). Once the user
  allows a tool for the thread, it isn't asked about again there.
- **Edit files** asks about them and **Read only** refuses them (CODEX-070), but a tool that calls
  itself harmless runs unasked in both (CODEX-071).
- **Full access** runs them all unasked.

A tool the user allowed for good in Codex's own settings runs unasked at every level. Reading a
resource that a server offers isn't a use of one of its tools, and Codex never asks about that. A
second opinion gets none of them.

In Edit files the sandbox reads most of the disk but writes only in the thread's checkout, in its
Git common dir when it's a linked worktree (so `git commit` works), and in the user's temp folder.
On Windows the elevated sandbox grants each writable root to `CodexSandboxUsers` with a capability
SID of its own; a sandboxed command was denied in Documents, Desktop, `~/.t3` and `~/.ssh` (the
coordinator's `codex sandbox -P :workspace` probe, 2026-12-20). The policy also sets
`networkAccess: false`; whether Windows enforces that hasn't been checked.

The temp folder is writable because the policy leaves `excludeTmpdirEnvVar` false, which is Codex's
default. Probes with codex-cli 0.177.1 in throwaway folders (2026-12-20): `codex sandbox -c
sandbox_mode=workspace-write` wrote in its own folder and in `%LOCALAPPDATA%\Temp`, and was denied
in a sibling folder. With `sandbox_workspace_write.exclude_tmpdir_env_var=true` the temp write was
denied too, while `TEMP` still pointed there, so tools that write temp files would fail. `-c
sandbox_mode=read-only` was denied in both its own folder and the temp folder. Excluding the temp
folder is a product decision and hasn't been made.

Before anything is sent, Mythra refuses a writable root that is a drive, the home folder or a
folder above it, or outside the checkout other than its confirmed Git common dir (CODEX-032). Only
Edit files has writable roots.

---

### CODEX-001 — Connection loss leaves every in-flight write in "delivery unknown"
- Status: active
- Seen in: 1.x, all platforms
- Symptom: The app-server exits or its stdout closes while `turn/start`, `turn/steer`, `command/exec` or a
  config write is pending. There's no reply, but the server may already have acted. 1.x originally
  retried RPCs once after a respawn, which can run a turn or command twice.
- Handling: On EOF, fail every pending request as `delivery unknown` (1.x used a
  `MYTHRA_DELIVERY_UNCERTAIN:` marker), never as "not sent". Re-send only safe reads after a respawn
  (`account/read`, `account/rateLimits/read`, `model/list`, `thread/list`, `thread/read`,
  `thread/turns/list`, `thread/search`, `skills/list`, `mcpServerStatus/list`, `gitDiffToRemote`,
  `fs/readFile`, `fs/readDirectory`, `fuzzyFileSearch`). Write RPCs surface a retry choice.
- Proof: `session.test.ts` "a turn in flight when Codex dies is never resent; a lost read is retried
  once" (fake app-server), and `crash.jsonl`: the installed Codex killed under a running command. The
  turn ends `failed`, and the thread resumed in a new process replays nothing.
- Last known versions: Codex 0.177.1 (recorded), 1.x 1.37.3
- Removal condition: Never. This is a property of stdio JSON-RPC, not a Codex bug.
- Source: lib.rs:10898-10900, lib.rs:11376-11390 (`RETRYABLE_METHODS`), lib.rs:239-258
  (`receive_server_reply`), lib.rs:11521-11532; docs/ARCHITECTURE.md:264 (the older "retries the
  affected RPC once" behaviour)

### CODEX-002 — Completion can arrive before the `turn/start` reply, and idle before `turn/completed`
- Status: active
- Seen in: 1.x; T3 independently
- Symptom: A fast turn emits `turn/started`, deltas and even `turn/completed` before the `turn/start`
  response is read. `thread/status/changed { idle }` can also arrive before `turn/completed`. 1.x
  folded a visible reply away and, in first-token timing, recorded a turn as idle when it hadn't ended.
- Handling: Register the run (thread, expected turn) before writing `turn/start`. Accept a terminal event
  for a run that has no acknowledged turn ID yet. Treat `idle` as a hint only: the turn's own
  `turn/completed` (or a bounded wait after idle) ends it. Learn the turn ID from whichever arrives first,
  the reply or `turn/started`.
- Proof: replay fixture with the order `turn/started`, `item/agentMessage/delta`, `thread/status/changed
  idle`, `turn/completed`, then the `turn/start` reply. The run ends once, as completed, with full text.
- Last known versions: Codex 0.177.1 (fixture `plain.jsonl`: `idle` arrives before `turn/completed`),
  0.172 (1.x), T3 against current Codex
- Removal condition: Never; ordering isn't guaranteed by the protocol.
- Source: 1.x commit `3c42f2a` (#362) body: "Codex can report a run idle before its turn/completed
  event"; src/lib/engine/turnDispatch.ts:29, :43-53; lib.rs:975 ("The RPC reply and the started event can
  arrive in either order"); T3 orchestration-v2/Adapters/CodexAdapter.ts:8643, :3320

### CODEX-003 — `account/login/start { apiKey }` replaces the ChatGPT sign-in of that whole `CODEX_HOME`
- Status: active (changes meaning under the shared-home default)
- Seen in: 1.x
- Symptom: Codex keeps one sign-in per `CODEX_HOME`. 1.x signed its *private* home in with an API key,
  which replaced ChatGPT there. With the user's own `CODEX_HOME`, the same call would sign the user's
  terminal Codex and Codex Desktop out of ChatGPT.
- Handling: In shared mode never call `account/login/start` with `apiKey` and never call
  `account/logout`. Read `account/read` and show which auth source is in use (PLAN: "providers handle
  sign-in"). API-key billing in shared mode runs through a model provider of Mythra's, never a login
  (CODEX-062, decisions/0011); a home signed in with an API key is refused. Before every billed request
  (`thread/start|resume|fork`, `turn/start`, `turn/steer`, `review/start`, `thread/compact/start`),
  check `account/read` (`refreshToken: false`) against the selected billing and refuse a mismatch.
- Proof: contract test that the shared-mode adapter never emits `account/login/start` with `type:
  "apiKey"` or `account/logout`; fixture where `account/read` returns `apiKey` while subscription is
  selected → send is refused before `turn/start`.
- Last known versions: Codex 0.172
- Removal condition: Codex supports more than one credential per home, or per-request auth selection.
- Source: src-tauri/src/provider_auth.rs:11-15, :388-400; lib.rs:11053-11071, :11120-11134, :11466-11476

### CODEX-004 — Windows Credential Manager caps a credential at 2,560 bytes; ChatGPT tokens don't fit
- Status: active (the homes Mythra prepares: Isolated and extra accounts; the shared home is the user's)
- Seen in: 1.x, Windows; Codex 0.177.1 on the PC (M2.3). A real login there takes 3,923 bytes.
- Symptom: With `cli_auth_credentials_store = "keyring"`, the ChatGPT browser sign-in ends on the
  callback page with HTTP 500 "Unable to persist auth file" right after the identity-provider step. The
  token bundle is bigger than a generic credential can hold. On 0.177.1 `codex login` ends with exit
  code 1 and "failed to write OAuth tokens to keyring: Attribute 'password encoded as UTF-16' is
  longer than platform limit of 2560 chars", and the home stays signed out. That now takes a config
  that also turns `secret_auth_storage` off, since the feature is stable and on by default.
- Handling: In an Isolated home on Windows, set `[features] secret_auth_storage = true` (Codex ≥ 0.140
  keeps only an encryption key in the keyring and the payload in an encrypted local-secrets file). It's
  re-asserted on every start because a stale profile can turn it off. An extra account's home keeps its
  login in its own `auth.json` (`cli_auth_credentials_store = "file"`). In shared mode, leave the
  user's store choice alone: their home on this PC already uses `auth.json`.
- Proof: `fixtures/codex/windowslogin.json` (`scripts/record-loopback.ts windowslogin`): the installed
  Codex signs three throwaway homes in with a decoy login of 4,236 bytes. With the user's config as it
  is, that fails as above. With the same config as Mythra prepares it, for an Isolated home and for an
  extra account, it signs in and reads the login back. `recordings.test.ts` checks that Mythra still
  writes those two configs, and that the real login in `login.jsonl` is over the limit too.
- Last known versions: Codex 0.177.1
- Removal condition: Codex drops the `secret_auth_storage` setting, so nothing can turn it off.
- Source: `packages/provider-codex/src/home.ts` (`managedIsolatedKeys`), `accounts.ts` (`prepare`);
  1.x lib.rs:4172-4182, lib.rs:4336-4338; src-tauri/src/run_discovery.rs:814-818

### CODEX-005 — Never write the user's `config.toml`; per-thread `config` is the only safe override
- Status: active (new rule for the shared-home default)
- Seen in: 1.x design (private home), 0.177.1 CLI help
- Symptom: 1.x rewrote its private `config.toml` on every start (managed keys, retired keys, relay URL,
  `project_doc_max_bytes = 0`, `developer_instructions = ""`). Doing that to `~/.codex/config.toml`
  would change the user's terminal Codex. On 0.177.1, `codex app-server -c key=value` is marked
  "Deprecated. Override a legacy configuration key."
- Handling: Shared mode never writes `config.toml` and never calls `config/value/write` or
  `config/value/delete` (1.x restricted those to `mcp_servers.*`; 2.0 doesn't need them). Pass Mythra's
  settings in the `config` object of `thread/start`, `thread/resume` and `thread/fork`. Isolated mode may
  own its home's `config.toml`, written with a line-preserving reconcile (1.x's approach), never a TOML
  re-serialise that drops comments.
- Proof: integration test that starts the adapter with a temp `CODEX_HOME` and asserts `config.toml`'s
  bytes and mtime are unchanged after a full turn; unit test for the Isolated reconcile keeping comments.
- Last known versions: Codex 0.177.1 (deprecation text)
- Removal condition: None while the shared home is the default.
- Source: lib.rs:4152-4183 (`managed_runtime_config`), :4230-4306 (`reconcile_config_toml`),
  :4308-4386 (`write_runtime_config`), :11174-11184; `codex app-server --help` on 0.177.1

### CODEX-006 — Native delegation must be pinned off on every thread start, resume and fork
- Status: active
- Seen in: 1.x
- Symptom: Project or profile config layers and omitted renderer config can re-enable Codex's own
  sub-agents (`collaboration.spawn_agent`, `features.multi_agent_v2`, `[agents] enabled`). A second
  delegation system then runs beside Mythra's. Dotted overrides like `agents.enabled` or
  `features.multi_agent.x` bypass a structured check. The effort `ultra`, which most real models list,
  turns it on as well.
- Handling: On `thread/start|resume|fork`, always set `config.agents.enabled` and
  `config.features.multi_agent_v2` to false, and refuse requests that use dotted `agents.*` /
  `features.multi_agent*` keys. 2.0 keeps Codex's own sub-agents off: every sub-agent goes through
  `mythra_delegate`, as with Claude Code (CLAUDE-081). `ultra` is never offered or sent. One more effort is offered as Codex lists it: `persistent`, which only `gpt-6.3-astra` has
  ("Keep working on long-running tasks"). Whether Mythra should offer it hasn't been decided.
- Proof: `ownagents.jsonl`: the installed Codex on `gpt-5.5` and `gpt-6.3-astra` in a project whose config
  turns sub-agents on. With the pins the model is offered no tool for them, and a call to
  `collaboration.spawn_agent` starts nothing (`parser.test.ts`). `nativeagent.jsonl` is the same without
  the pins: seven more tools, and the call starts one. Unit test of the param builder: every
  start/resume/fork carries the pinned flags; a dotted override is rejected. `recordings.test.ts` reads the real models in `login.jsonl` without `ultra`.
- Last known versions: Codex 0.177.1
- Removal condition: none while Mythra runs sub-agents itself, unless Codex adds a single kill switch.
- Source: lib.rs:4829-4877 (`enforce_codex_delegation_config`), :4146

### CODEX-007 — MCP tool named like a native tool is routed to the native tool
- Status: active
- Seen in: 1.x (Windows report, fixed in `626320d`)
- Symptom: Mythra's bridge exposed `spawn_agent`. Codex also has `collaboration.spawn_agent`, and the
  model called the native one. Sub-agents went to the wrong provider.
- Handling: Give every Mythra MCP tool a unique, prefixed name (`mythra_report`, `mythra_plan_read`, as
  PLAN already does) and name the server `mythra`, not something generic.
- Proof: contract test that no Mythra tool name equals a Codex built-in tool name from the generated
  bindings' tool list (keep a fixture list of built-ins).
- Last known versions: Codex at 2026-08-26
- Removal condition: Codex namespaces MCP tools in the model-visible name.
- Source: commit `626320d` (src-tauri/src/agents.rs `TOOL_SPAWN` rename); lib.rs:4146

### CODEX-008 — Unknown server→client requests: answer them, but fail closed
- Status: active (1.x handling must change)
- Seen in: 1.x
- Symptom: A newer runtime sends a request method the client doesn't know (a new consent or elicitation
  type). If nobody answers, the turn hangs with no diagnostic. 1.x answered `{}`, which a permission-style
  request might read as a default rather than a refusal.
- Handling: Answer every unrecognised server request immediately with a JSON-RPC **error** (never `{}`),
  record a warning row naming the method, and audit it. PLAN: "unknown permission requests fail closed".
- Proof: replay fixture with an invented `item/fooApproval/request`; assert an error reply is written
  within the same tick and the turn isn't approved.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: src/lib/codexEvents.ts:689-703; docs/ARCHITECTURE.md:237 (Claude side already used an error)

### CODEX-009 — Server request IDs are reused across app-server restarts
- Status: active
- Seen in: 1.x
- Symptom: A restarted app-server numbers its requests from the start again. An approval answered after
  a restart can be written to the new process under an ID that now means a different request.
- Handling: Key each pending server request by (runtime instance, id) and mint a per-request receipt. A
  response must match instance, method, thread, turn and item, and is consumed exactly once. Never start
  a server to deliver a response; if that instance is gone, the request is expired.
- Proof: fake server restarts and re-issues id `0` for a different approval; the stale UI answer is
  refused.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: lib.rs:1140-1198 (`codex_server_request_identity`, `consume_codex_server_request`),
  lib.rs:11583-11612 (`codex_respond`), lib.rs:10869-10879

### CODEX-010 — `serverRequest/resolved` and turn end silently invalidate pending questions
- Status: active
- Seen in: 1.x
- Symptom: A pending request can expire (turn completed, timeout, answered elsewhere). Codex ignores a late
  answer without an error.
- Handling: Drop the pending request on `serverRequest/resolved` (`params.requestId`) and on its turn's end;
  refuse UI answers for dropped requests. On reconnect, rebuild pending approvals only from the live
  instance's own list, never from history.
- Proof: fixture `serverRequest/resolved` arrives, then the UI answers; assert no write to stdin.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: lib.rs:10273-10279, lib.rs:10863-10868, lib.rs:11562-11581

### CODEX-011 — Startup-only config is ignored for a thread already loaded in that process
- Status: active
- Seen in: 1.x; T3
- Symptom: `thread/resume` on a thread the running app-server already has loaded keeps the loaded config.
  New MCP servers, instructions or delegation flags don't apply. T3 also found that a loaded thread keeps
  config overrides across an in-place resume and fails every turn if one names a stdio MCP server the
  config no longer defines. A resume applies new settings without sending `thread/settings/updated`.
- Handling: Track which threads each runtime instance has loaded (any notification naming the thread
  counts). Treat "loaded in this instance" as a different state from "cold". When startup-only config
  changed, either restart the process when idle or create a new provider session. T3 launches with
  `-c thread_unload_delay_secs=0` so idle threads unload at once.
- Proof: fake runtime that remembers loaded threads; assert the adapter chooses restart/new session when
  bindings changed, and plain resume otherwise.
- Last known versions: Codex 0.172 (1.x); T3 current
- Removal condition: Codex re-applies config on resume or reports the effective config per thread.
- Source: src/lib/codex.ts:228-236; lib.rs:270-276, :285-288, :10800-10809; T3
  orchestration-v2/Adapters/CodexAdapter.ts:2717-2719, :8980; T3 provider/codexLaunchArgs.ts:19-28

### CODEX-012 — `thread_unload_delay_secs` breaks `--strict-config` before 0.154
- Status: unverified
- Seen in: T3
- Symptom: With `--strict-config`, Codex before 0.154 rejects the key `thread_unload_delay_secs`.
- Handling: Pass it only on ≥ 0.154 or without strict config. With a 0.177.1 floor this is moot.
- Proof: none needed if the minimum version is ≥ 0.154; otherwise a launch-args unit test.
- Last known versions: Codex 0.154 (T3)
- Removal condition: 2.0's minimum Codex is ≥ 0.154.
- Source: T3 provider/codexLaunchArgs.ts:19-28

### CODEX-013 — Idle threads get unloaded, which kills their terminals without completing items
- Status: unverified
- Seen in: T3
- Symptom: Codex unloads idle threads. MCP requests against an unloaded thread fail until it's resumed.
  Unloading kills the thread's terminals but doesn't complete their command items; `thread/closed`
  arrives. Resume is refused for a thread still unloading after `thread/unsubscribe` until `thread/closed`,
  and for one archived elsewhere until it's unarchived.
- Handling: Handle `thread/closed` by closing any open command items as ended. Before resume, wait for a
  pending `thread/closed`; unarchive before resuming an archived thread. Before Mythra closes an idle session it
  asks `thread/backgroundTerminals/list`: a command still listed keeps it open, and so does an unreadable
  list, unless the thread was unloaded.
- Proof: replay fixture `thread/closed` with an open `commandExecution` item; assert the item settles.
- Last known versions: T3 against current Codex
- Removal condition: Codex completes items on unload.
- Source: T3 orchestration-v2/Adapters/CodexAdapter.ts:6435-6437, :8940-8941, :9519-9522

### CODEX-014 — Events without `threadId`, and child-thread events, must not land on the visible thread
- Status: active
- Seen in: 1.x
- Symptom: Some notifications carry no `threadId`. Routing them to "the active thread" put background
  output into whatever thread was open. Native child threads' turns also announce themselves with
  `turn/started` on their own IDs, and the root sometimes names itself as its own receiver.
- Handling: Route strictly by `threadId`. ID-less notifications go to a runtime-level bucket and never
  settle a run. Ignore a child whose ID equals its parent's.
- Proof: replay fixture interleaving two threads plus one ID-less `warning`; assert per-thread transcripts.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: src/lib/codexEvents.ts:18-24, :328-331, :615-620

### CODEX-015 — `thread/status/changed` may carry an unknown type; `systemError` comes before the reason
- Status: active
- Seen in: 1.x; Codex 0.177.1 (M2.3's `usagelimit` recording)
- Symptom: A newer runtime sends a status type the client doesn't know. Treating it as idle flips a running
  thread to idle. A turn that fails says `systemError` first; why comes after it, in `error` and again
  in `turn/completed` (13 ms later in the recording). 2.0 ended the turn at `systemError`, so every
  failed turn read "Codex reported a system error.", and one stopped by the plan's limit never offered
  to continue on another account. 1.x also saw a `systemError` that no `turn/completed` followed.
- Handling: Ignore unknown status types. A `systemError` during a turn marks it as failing, and
  `turn/completed` ends it with its reason. If that hasn't come 5 s later (`failGraceMs`), or the
  process or the session ends first, the turn ends as failed with the last `error` Codex gave, text kept.
- Proof: `usagelimit.jsonl`: its replay in `parser.test.ts` and the contract suite's usage-limit case
  end with Codex's own words and the kind `usageLimit`. Without a completion: `session.test.ts` "ends a
  turn Codex broke off and never completed, with the reason Codex gave", and `parser.test.ts` "ignores
  unknown status types; a systemError with no completion still fails the turn".
- Last known versions: Codex 0.177.1 (the order), 0.172 (no completion)
- Removal condition: Never.
- Source: `packages/provider-codex/src/parser.ts` (`fail`), `session.ts`; 1.x
  src/lib/codexEvents.ts:629-653

### CODEX-016 — Terminal output is base64 that can split a UTF-8 character across chunks
- Status: active
- Seen in: 1.x
- Symptom: `command/exec/outputDelta` sends `deltaBase64` chunks. A multibyte character split between
  chunks decodes as U+FFFD if each chunk is decoded alone; a decoder shared across processes glues one
  stream's leftover bytes onto another's.
- Handling: One streaming `TextDecoder` per (process, stream), with `stream: true`, evicted LRU.
- Proof: unit test splitting "é漢🚀" at every byte offset across two chunks, plus two interleaved streams.
- Last known versions: Codex 0.172
- Removal condition: Codex sends text instead of bytes (then still check the boundary).
- Source: src/lib/codexEvents.ts:62-100, :583-590

### CODEX-017 — A lone UTF-16 surrogate in `turn/start` input is never answered
- Status: unverified
- Seen in: T3
- Symptom: Codex rejects a `turn/start` whose text contains a lone surrogate and never replies, so the
  start hangs.
- Handling: Truncate by code point, never by UTF-16 unit; validate outgoing strings are well-formed
  (`String.prototype.isWellFormed`) before any write.
- Proof: unit test that every truncation helper keeps surrogate pairs whole; adapter test refusing a
  malformed string before I/O.
- Last known versions: T3 against current Codex
- Removal condition: Codex replies with an error.
- Source: T3 orchestration-v2/Adapters/CodexAdapter.ts:545-548

### CODEX-018 — `tokenUsage.total` is cumulative billing; `last` is the context signal
- Status: active
- Seen in: 1.x
- Symptom: `thread/tokenUsage/updated` `total` counts the same prefix on every request; using it as
  context occupancy overstates it. A delayed update from an older turn can overwrite a newer turn's
  context.
- Handling: Context = `last.*` and `modelContextWindow`; billing = `total.*`. If the event's `turnId`
  isn't the current turn, record billing but keep the current context.
- Proof: replay fixture with two turns where turn 1's usage arrives after turn 2 started.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: src/lib/codexEvents.ts:542-581

### CODEX-019 — Context compaction items may lack an `id`
- Status: active
- Seen in: 1.x
- Symptom: `contextCompaction` started/completed halves without `item.id` produce two markers; replayed
  starts reopen a settled marker.
- Handling: Fall back to `context-compaction-<turnId>` as the key; ignore a replayed start for a settled
  marker. Flush buffered text before placing the marker.
- Proof: replay fixture with ID-less compaction start and completion → one marker.
- Last known versions: Codex 0.172
- Removal condition: Codex always sends an item ID.
- Source: src/lib/codexEvents.ts:191-214

### CODEX-020 — Compaction and `additionalContext` changed in 0.171
- Status: unverified
- Seen in: T3
- Symptom: From 0.171 Codex keeps `additionalContext` in the compacted history; restoring it after
  compaction duplicates it. Older Codex dropped client developer messages during compaction.
- Handling: Don't re-inject per-turn context after compaction on ≥ 0.171. This matters for PLAN's
  "visible exactly once" fixture.
- Proof: recorded 0.177.1 transcript around a compaction; assert instructions appear once. The
  adapter never re-sends them per turn (`packages/provider-codex/src/exactly-once.test.ts`); the
  compaction itself is still unrecorded.
- Last known versions: Codex 0.171 (T3)
- Removal condition: Minimum Codex ≥ 0.171 and the check is in the "exactly once" fixture.
- Source: T3 orchestration-v2/Adapters/CodexAdapter.ts:2464-2470

### CODEX-021 — Effort applies on `turn/start`; `turn/steer` carries no settings
- Status: unverified
- Seen in: T3
- Symptom: Codex applies reasoning effort from `turn/start`; resume discards a pinned effort. `turn/steer`
  carries no settings, and turns Codex starts on its own reuse the thread's.
- Handling: Send model, effort and service tier on every `turn/start`. Bind a queue/steer to the run's
  settings; a settings change goes through a new turn, not a steer.
- Proof: adapter test asserting `turn/start` always includes effort; steer path never claims to change it.
- Last known versions: T3 against current Codex
- Removal condition: Codex persists effort per thread.
- Source: T3 orchestration-v2/Adapters/CodexAdapter.ts:349-352, :9629

### CODEX-022 — Interrupt is answered before the turn ends; Codex may start turns on its own
- Status: active
- Seen in: T3; partly 1.x
- Symptom: `turn/interrupt` returns before the turn actually ends. Codex can add a turn start to a turn
  that still runs, and can accept an interrupted `turn/start` whose `turn/started` arrives late. It can
  also acknowledge `turn/start` before recording the user message.
- Handling: Stop is `stopping` until `turn/completed` (status `interrupted`) arrives. Track "orphan" turns
  no run owns. If a turn ended `interrupted` while its prompt was pending, check whether the prompt was
  recorded before claiming delivery.
- Proof: replay fixture interrupt → reply → late deltas → `turn/completed interrupted`
  (`interrupt.jsonl`: the reply arrives, then `idle`, then `turn/completed interrupted`; the running
  command's `item/completed` comes only once Mythra ends it, after the turn: CODEX-051).
- Last known versions: Codex 0.177.1; T3 against current Codex
- Removal condition: Never.
- Source: T3 orchestration-v2/Adapters/CodexAdapter.ts:2879-2881, :8735, :9231; 1.x
  src/lib/codexEvents.ts:615-620

### CODEX-023 — A late interrupt error is read on the *next* request
- Status: unverified
- Seen in: T3
- Symptom: A proxy can reject an interrupt after its response ended; Codex reports that error on the next
  request, after recording the steer in the thread.
- Handling: Decode a "late interrupt" error on the next reply separately from that request's own failure.
- Proof: recorded fixture once seen on the PC; until then, unit test of the decoder using T3's shape.
- Last known versions: T3 against current Codex
- Removal condition: Codex returns the error on the interrupt.
- Source: T3 orchestration-v2/Adapters/CodexAdapter.ts:1390-1392

### CODEX-024 — Billing provider must come from native thread metadata, not the UI
- Status: active
- Seen in: 1.x
- Symptom: Any `model_provider` other than a Mythra-configured one may silently use the OpenAI credential.
  A provider label from the UI can be stale.
- Handling: Before billed requests on an existing thread, read `thread/read { includeTurns: false }` and
  use `thread.modelProvider`. Cache it per runtime instance.
- Proof: fixture `thread/read` reports a different provider than the UI hint; the billing check uses the
  native one.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: lib.rs:11448-11479 (comment at :11467)

### CODEX-025 — Built-in provider IDs are reserved; shadowing one fails the whole config load
- Status: active (relevant to users' own config)
- Seen in: 1.x
- Symptom: Codex reserves `openai`, `ollama`, `lmstudio` and `amazon-bedrock`. A `model_providers`
  entry with one of those names fails the entire config load, and every thread fails to start.
- Handling: Never define those IDs. When `thread/start` fails on config load, show Codex's message as a
  config error in the user's `config.toml`, not as a Mythra bug.
- Proof: fixture of a failed `thread/start` with the config-load error → specific user-facing error.
- Last known versions: Codex 0.172
- Removal condition: Codex allows overriding built-ins.
- Source: docs/ARCHITECTURE.md:224; src/lib/providerIds.ts:13

### CODEX-026 — Config warnings appear at the top of every new thread
- Status: active
- Seen in: 1.x (fixed in `ba8b542`)
- Symptom: Codex 0.172 sends `configWarning` (and `warning`) for deprecated or under-development keys:
  `multi_agent_mode` (no longer read), `[features].multi_agent` (deprecated for `[agents].enabled`),
  `agents.max_threads` with `max_concurrent_threads_per_session` (duplicate),
  `default_mode_request_user_input` (under development). Fallback model-metadata warnings also arrive for
  unknown models.
- Handling: Show `configWarning` once per runtime in a settings/health surface, not in the transcript.
  Don't send keys Codex has retired. `suppress_unstable_features_warning = true` only in Isolated mode.
- Proof: replay fixture with three `configWarning`s on `thread/start`; transcript has none, health shows them.
- Last known versions: Codex 0.172
- Removal condition: Review on each Codex upgrade.
- Source: commit `ba8b542`; lib.rs:4192-4227; src/lib/codexEvents.ts:654-670

### CODEX-027 — Two auth signals: `account/login/completed` and `account/updated`
- Status: active
- Seen in: 1.x
- Symptom: Browser sign-in success is confirmed by `account/login/completed`; `account/updated` may or may
  not follow. `account/updated { authMode: null }` means signed out.
- Handling: Leave "waiting for sign-in" on `account/login/completed` alone; treat `authMode: null` as
  signed out. Stderr text that looks like an auth error only triggers an `account/read` check, because
  stderr is shared with MCP servers and custom providers.
- Proof: replay fixtures: login completed without `account/updated`; `authMode: null`.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: src/lib/codexEvents.ts:117-123, :671-688

### CODEX-028 — `account/rateLimits/updated` with no windows must clear the quota
- Status: active
- Seen in: 1.x
- Symptom: A valid update that carries no windows leaves a stale percentage on screen if ignored.
- Handling: Parse push and poll (`account/rateLimits/read`) with one parser. An empty **read**
  clears; since 0.177 a push is sparse and an empty one changes nothing (CODEX-054). Don't call
  `account/rateLimits/read` under API-key billing (no quota). Windows are named by
  `windowDurationMins` (300 → `5h`, 10080 → `weekly`), never by `primary`/`secondary`: a ChatGPT
  Pro Lite read has only a weekly `primary`.
- Proof: `packages/provider-codex/src/limits.test.ts` on a scrubbed recording of
  `account/rateLimits/read` (`fixtures/codex/rate-limits-read.json`), plus the empty read and the
  API-key case through the fake app-server.
- Last known versions: Codex 0.177.1 (read recorded 2026-12-20)
- Removal condition: Never.
- Source: src/lib/codexEvents.ts:591-598; lib.rs:11405-11408

### CODEX-029 — The executable can be replaced while Mythra runs; the path is not the binary
- Status: active
- Seen in: 1.x
- Symptom: The official installer retargets its link in place; npm upgrades replace the package; the
  version probed can belong to a file that changed during the probe. A running app-server keeps the old
  version loaded.
- Handling: Identify the executable by file identity (volume serial + file index on Windows, dev + inode
  elsewhere) plus size and mtime, before and after `--version`. Report "installed differs from running"
  and restart only when idle. The adapter looks for Codex again when the identity at its path changed, and the
  identity is part of the app-server's profile, so new sessions never join a process of the old version.
  See PLATFORM-012 for identity details.
- Proof: test that swaps the file between the two identity reads; probe result is discarded.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: lib.rs:4524-4570, lib.rs:6174-6211, lib.rs:10627-10636, src/lib/codex.ts:19-38

### CODEX-030 — Codex discovery on Windows: official installer first, npm shims resolved to `codex.exe`
- Status: active
- Seen in: 1.x (`1253a05`)
- Symptom: GUI launches have a sparse PATH. `where.exe` can return WindowsApps alias paths that exist but
  can't be launched. npm's `codex.cmd` would put prompt text through `cmd.exe` parsing. If the official
  install exists but is broken, falling back to an older npm copy hides the problem.
- Handling: Order: `MYTHRA_CODE_CODEX_PATH` override → official launcher
  (`%CODEX_INSTALL_DIR%` or `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`) → npm native binary
  under `%APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-{x64,arm64}\vendor\<triple>\{bin,codex}\codex.exe`
  → `where.exe`. Accept a candidate only if `--version` runs (3 s timeout). If the official markers exist
  but it won't start, stop with an error. T3: keep launcher symlinks intact because version-manager shims
  dispatch by their invoked name.
- Proof: Windows launch fixture with a fake tree for each layout, a WindowsApps-style unlaunchable file,
  and a broken official install.
- Last known versions: Codex 0.172; npm layout `bin/` since 2026-08
- Removal condition: Review when Codex changes its installer.
- Source: lib.rs:4406-4462, :4572-4734; T3 provider/CodexInstallation.ts:463, :494

### CODEX-031 — The app-server's environment reaches every command the agent runs
- Status: active
- Seen in: 1.x
- Symptom: Codex hands its own environment to shell commands. Secrets in the app-server's environment
  (provider keys, relay tokens) are readable by the agent. Inherited `OPENAI_API_KEY`, `CODEX_API_KEY`,
  `OPENAI_BASE_URL`, `AZURE_OPENAI_*` silently change billing or destination.
- Handling: Strip `OPENAI_API_KEY`, `CODEX_API_KEY`, `OPENAI_ACCESS_TOKEN`, `OPENAI_BASE_URL`,
  `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_ENDPOINT` unless the user
  chose API-key billing. Never put a secret in the app-server's env or argv; the engine's `/mcp` token is
  per run and scoped. The exceptions are the OpenRouter key (M3.25) and the user's OpenAI key (M3.32):
  Codex reads a model provider's key only from its environment, so each is in one variable of its own
  app-server there, and every thread on it blanks that variable for commands (OPENROUTER-001,
  CODEX-063).
- Proof: spawn test asserting the child env has none of those keys and no Mythra token.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: lib.rs:10569-10598, lib.rs:10613-10616; commit `71f40d6`

### CODEX-032 — Workspace-write sandbox for a linked worktree needs the shared Git dir
- Status: active
- Seen in: 1.x
- Symptom: In a managed worktree, `git commit` writes to the main repository's common `.git` dir, outside
  the worktree. A `workspaceWrite` sandbox with only the worktree root blocks it.
- Handling: Send the thread's `cwd` and an explicit `sandboxPolicy` on every `turn/start` (and
  `command/exec`), with the cwd as a writable root plus, for a linked worktree, its Git common dir.
  `sandbox.ts` reads the common dir from the `.git` file and counts it only when Git's own back-link
  confirms it: the file names `<common>/worktrees/<id>`, and that folder's `gitdir` file points back
  at this checkout's `.git`. Otherwise an agent that can write the checkout could rewrite its `.git`
  file to name any folder and get write access there on the next turn; such a checkout is refused
  with a hint to run `git worktree repair`. Any other root is refused if it's a drive or filesystem
  root, the home folder or a folder above it (also when reached through a link or junction), or
  outside the checkout. The refusal is `ProviderError("unsupported")`, thrown by open, resume and
  send before a process starts or a request is written, so the engine shows it and knows nothing
  was sent. Read only, Ask first and Full access have no writable roots and aren't checked (Ask
  first has no sandbox since decisions/0009, CODEX-060). 1-16 roots.
- Proof: `sandbox.test.ts`: a drive, the home folder, a folder above it, a junction to it and a folder
  outside the checkout are refused; a real linked worktree adds its common dir; a tampered `.git`
  file, and a checkout whose `.git` borrows another worktree's admin dir, are refused; a thread in the
  home folder is refused in sandboxed modes before any process or request. `session.test.ts` checks
  that `turn/start` carries the cwd and the policy.
- Last known versions: Codex 0.177.1 (adapter and probes, 2026-12-20), 0.172 (1.x)
- Removal condition: Never.
- Source: lib.rs:11186-11255 (`validate_sandbox_policy` at :11192)

### CODEX-033 — `command/exec` timeouts: default 300 s, `disableTimeout` needs ≥ 0.145
- Status: active (only if 2.0 uses `command/exec`)
- Seen in: 1.x
- Symptom: `command/exec` replies only when the process exits. Older runtimes ignore unknown fields, so
  `disableTimeout` silently becomes the default deadline. Combining it with `timeoutMs` is invalid.
- Handling: Client-side deadline = `timeoutMs` (default 300,000) + 30 s; none when `disableTimeout`.
  Every other RPC gets 120 s. Writes to stdin are bounded separately (120 s).
- Proof: unit test of the deadline function.
- Last known versions: Codex 0.145-0.172
- Removal condition: 2.0 doesn't use `command/exec` (checks run in the engine).
- Source: lib.rs:194-237

### CODEX-034 — `command/exec` on Windows escapes embedded quotes before `cmd.exe` sees them
- Status: deferred (the adapter never sends `command/exec`; checks run through `mythra-spawn`.
  Reactivate if any code starts using `command/exec`.)
- Seen in: 1.x (`5e3da90`)
- Symptom: Codex's Windows process launcher escapes quotes in an argv element, so
  `cmd /d /s /c 'cd "folder with spaces" && …'` reaches cmd with `\"`. `cd` fails, or quoted setup falsely
  succeeds.
- Handling: 1.x ran `powershell.exe -NoProfile -NonInteractive -EncodedCommand <UTF-16LE base64>` that
  starts one cmd with a raw command line (choosing the shorter of two encodings, capped at 30,000
  characters). In 2.0 the engine runs checks itself through `mythra-spawn`, which avoids this.
- Proof: Windows fixture running `cd "a b" && echo ok` through whichever path 2.0 uses.
- Last known versions: Codex at 2026-09-24
- Removal condition: 2.0 never sends free-form shell lines through `command/exec`.
- Source: src/lib/shellCommand.ts:34-56; commit `5e3da90`

### CODEX-035 — Delta floods: coalesce, but flush the first assistant delta at once
- Status: deferred (the adapter yields one event per delta, in order; the engine's ~50 ms text
  batching for the timeline (M2.8) owns coalescing. Reactivate if the adapter starts batching.)
- Seen in: 1.x
- Symptom: Deltas arrive hundreds per second; app-server lines often exceed 8 KiB (diffs, command
  output). Per-line delivery stalls the UI; batching delays the first token. A ready stream can starve a
  timer-based flush.
- Handling: Read stdout with a 64 KiB buffer. Batch notifications whose method ends in `Delta` or `/delta`
  for 25 ms, 128 events or 256 KiB, checking thresholds after every append. Flush the first
  `item/agentMessage/delta` of each turn alone. Flush the batch before any non-delta message to keep
  order. Never split or reorder.
- Proof: replay benchmark of a 5,000-delta turn; ordering test with a non-delta between deltas.
- Last known versions: Codex 0.172
- Removal condition: Never (engine-side batching matches PLAN's ~50 ms text batching).
- Source: lib.rs:10296-10350, :10487-10556, :10811-10862

### CODEX-036 — Text streams open with an empty item before the first delta
- Status: active
- Seen in: T3
- Symptom: Codex opens text streams with an empty item before any delta. A UI that renders on item start
  shows an empty bubble.
- Handling: Don't materialise an assistant row until it has text.
- Proof: replay fixture with empty `item/started` then deltas (`plain.jsonl`).
- Last known versions: Codex 0.177.1; T3 against current Codex
- Removal condition: Never.
- Source: T3 orchestration-v2/Adapters/CodexAdapter.ts:6525

### CODEX-037 — `initialize` must opt into the experimental API
- Status: active
- Seen in: 1.x
- Symptom: Several methods 1.x used are experimental; without `capabilities.experimentalApi: true` they
  aren't available.
- Handling: Send `initialize { clientInfo, capabilities: { experimentalApi: true, … } }` then the
  `initialized` notification. 1.x also sent `requestAttestation: false` and
  `mcpServerOpenaiFormElicitation: true`. Generate TS bindings from the installed binary
  (`codex app-server generate-ts`) and record the version they came from.
- Proof: handshake test against the real 0.177.1 binary in M0.10; the recordings, which start at
  `initialize` (see Recordings above).
- Last known versions: Codex 0.177.1
- Removal condition: The methods 2.0 uses become stable.
- Source: lib.rs:10281-10294, lib.rs:10946-10956

### CODEX-038 — Thread previews and search snippets can be huge
- Status: active
- Seen in: 1.x
- Symptom: `thread/list`, `thread/search`, `thread/start|resume|read|fork` return `preview`, which repeats
  the whole first prompt; search returns full-text `snippet`s. Large IPC payloads for one sidebar line.
- Handling: Bound previews to 320 graphemes and drop snippets at the adapter boundary. Mythra's own store
  owns titles anyway.
- Proof: unit test with a 1 MB preview.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: lib.rs:11257-11310 (`bound_thread_previews` at :11279)

### CODEX-039 — Shared home: `thread/list` returns the user's terminal and Desktop threads too
- Status: active (new under the shared-home default)
- Seen in: 2.0 design; 1.x usage index read every rollout in `~/.codex`
- Symptom: With the user's own `CODEX_HOME`, `thread/list` and rollouts include threads from the Codex CLI,
  Codex Desktop and other apps. Another process (`codex app-server daemon`, Desktop) may have the same
  thread loaded and be writing to it.
- Handling: Mythra's IDs are independent; keep a mapping from Mythra attempt to Codex thread ID and never
  list foreign threads as Mythra's. Before resuming a thread Mythra didn't create, treat it as an import.
  Don't resume a thread another process is running (check `thread/read` status; quarantine if unsure).
- Proof: integration test with a temp home seeded with a foreign rollout; it doesn't appear as a Mythra
  thread. `crash.jsonl`: a thread whose app-server was killed in the middle of a command reads
  `notLoaded` in the next one, not `active`, so Mythra resumes it.
- Last known versions: Codex 0.177.1
- Removal condition: None while the shared home is the default.
- Source: src-tauri/src/usage_index.rs (commit `10ef0de` body); `codex app-server --help` 0.177.1

### CODEX-040 — "Always allow" execpolicy amendments are saved in the user's Codex rules
- Status: active (scope changes under the shared-home default)
- Seen in: 1.x
- Symptom: A command approval can offer `acceptWithExecpolicyAmendment`; accepting saves a prefix rule in
  Codex's command rules for later sessions. In shared mode that's the user's real `~/.codex` rules, which
  their terminal Codex also uses.
- Handling: Echo the provider's own option object unchanged. Label it as saved to Codex's own rules,
  affecting the terminal too. Show the uncovered parts of compound commands. Offer only options whose
  scope can be described exactly; drop others. Fall back to the documented decision set per method when
  `availableDecisions` is absent. `acceptForSession` for network requests is keyed by environment, host,
  protocol and port, but the request only carries host and protocol, so 1.x hid it.
- Proof: unit tests of the approval-choice builder for each method and the legacy decision mapping.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: src/lib/approvalChoices.ts:201-316

### CODEX-041 — Don't inject AGENTS.md when Codex reads it itself
- Status: active (inverted by the shared-home default)
- Seen in: 1.x
- Symptom: 1.x's private home set `project_doc_max_bytes = 0` and `developer_instructions = ""` so it could
  inject `~/.codex/AGENTS.md` and the project's AGENTS.md itself. With the user's home, Codex reads them;
  injecting them too doubles them.
- Handling: Shared mode: let Codex discover AGENTS.md (and `AGENTS.override.md`); inject only layers it
  can't see. Isolated mode: decide explicitly and cover with the PLAN "exactly once" fixture.
- Proof: the "exactly once" fixture from PLAN section 3: `apps/engine/src/features/agent-context.test.ts`
  (native files are never in a session's instructions) and `packages/provider-codex/src/exactly-once.test.ts`.
  Isolated mode is covered by the resolution test in `packages/relay/src/instructions.test.ts`.
- Last known versions: Codex 0.172
- Removal condition: None.
- Source: lib.rs:4155-4162, :4341-4345; commit `75833f7` body

### CODEX-042 — Supervisor restart after a crash: 1.5 s grace, at most once a minute, never replay
- Status: active
- Seen in: 1.x
- Symptom: Restarting immediately after an exit races the cutoff of the old tree. Restarting in a loop
  hides a broken install.
- Handling: Only after the old process tree's cutoff is confirmed, wait 1.5 s and start a replacement; if
  it dies again within 60 s, pause for a minute and say so; the next message after that may start it again. A replacement never resumes an interrupted turn or resends
  anything. If the cutoff can't be confirmed, keep the old work assigned to the old instance
  (quarantine).
- Proof: fake runtime that exits twice in 10 s → one restart, then "paused", and startable again a minute later.
- Last known versions: Codex 0.172
- Removal condition: Never.
- Source: src-tauri/src/runtime_supervisor.rs:10-50; lib.rs:10905-10918

### CODEX-043 — Refreshing models or skills means restarting an idle server
- Status: active
- Seen in: 1.x
- Symptom: Some catalog or capability changes only show after a restart. Restarting kills running turns
  and `command/exec` processes.
- Handling: Reserve the runtime (refuse new work), check nothing is active, then restart. Busy → defer.
  Re-check after the reservation because a retryable read can slip in.
- Proof: lifecycle table test: reservation refused while a turn runs.
- Last known versions: Codex 0.172
- Removal condition: Codex pushes catalog updates.
- Source: src/lib/codex.ts:181-226; lib.rs:12086-12120; lib.rs:909-920

### CODEX-044 — Skill roots must be confirmed on the process that dispatches the turn
- Status: deferred (the adapter doesn't send `skills/extraRoots/set`; Codex discovers skills in
  `CODEX_HOME`. Reactivate with relay's injected skill layer, `OpenOptions.skillRoots`.)
- Seen in: 1.x
- Symptom: `skills/extraRoots/set` sent to one app-server instance; the turn then dispatched to a
  replacement after a crash, without the roots.
- Handling: Fence `skills/extraRoots/set` and `turn/start` with the same expected runtime instance;
  skip resending identical roots only when confirmed on that instance.
- Proof: fake runtime replaced between roots and turn; turn refused or roots resent.
- Last known versions: Codex 0.172
- Removal condition: 2.0 relies on `CODEX_HOME` skills only.
- Source: commit `3c42f2a` (#362) body, "Confirm skill roots on the dispatching Codex process";
  lib.rs:11329-11331, :11361

### CODEX-045 — OpenRouter/LM Studio through Codex: relay-era quirks
- Status: obsolete (PLAN: these work only through the user's own Codex config, best effort)
- Seen in: 1.x
- Symptom: OpenRouter rejects schemas whose `required` names undeclared properties; maps Codex's
  cache-only `web_search` tool to paid live search; rejects unknown reasoning efforts; axum's 2 MiB body
  limit gave local 413s; `serde_json` reorders object keys.
- Handling: None in 2.0. If a user's OpenRouter config misbehaves, surface the provider error
  (`INVALID_ARGUMENT` with `function_declarations` / `required[` means a tool schema was rejected).
- Proof: none.
- Last known versions: Codex 0.172
- Removal condition: Already obsolete; revisit if first-class OpenRouter returns after 2.0.
- Note: First-class OpenRouter returned in M3.25 (decisions/0010) without the relay. Its quirks are in
  [openrouter.md](openrouter.md): the hosted `web_search` is OPENROUTER-002, efforts OPENROUTER-007
  and tool schemas OPENROUTER-008.
- Source: src-tauri/src/openrouter_relay.rs:1-8, :307-330, :377-420; commit `71f40d6`;
  src/lib/codexEvents.ts:51-53

### CODEX-046 — Windows: Codex's own install leaves handles open and can't be overwritten while running
- Status: active
- Seen in: T3
- Symptom: Windows Defender or process rundown holds `codex.exe` briefly after `--version` exits; Windows
  refuses to overwrite or delete a running executable, so a warm helper process blocks updates.
- Handling: Retry renames for ~1 s; keep idle helper app-servers short-lived (T3: 30 s); close every
  Codex process before an update. Settings › Updates does that for an install whose files are replaced (npm,
  WinGet): it waits for running agents, closes idle sessions and idle app-servers (`stopIdle`), and holds new
  ones back until the update ended. A Codex open elsewhere still blocks it, and the row says so. Codex's own
  installer puts each release in a folder of its own, so it isn't affected (CODEX-073).
- Proof: `program-updates.test.ts` in apps/engine: refused while a turn runs, idle session closed and reopened;
  `updates.test.ts` with `fixtures/codex/update.json`: npm's EBUSY text in plain words. The Windows refusal
  itself was seen by T3, not on 2.0.
- Last known versions: T3 against current Codex
- Removal condition: Mythra no longer updates Codex.
- Source: T3 provider/CodexInstallation.ts:768-772, provider/CodexProvider.ts:942-944

### CODEX-047 — Expand `~` in `CODEX_HOME` before spawning
- Status: unverified
- Seen in: T3
- Symptom: `spawn` passes a literal `~` in `CODEX_HOME`, which Codex rejects.
- Handling: Resolve the Isolated home to an absolute path before setting the env var.
- Proof: unit test of the env builder.
- Last known versions: T3 against current Codex
- Removal condition: Never.
- Source: T3 provider/CodexProvider.ts:658

### CODEX-048 — Codex writes project trust into the user's config.toml, at the latest when a turn runs a command
- Status: active (new under the shared-home default)
- Seen in: 2.0 recording on the PC (M2.3), Windows
- Symptom: After a turn that ran a shell command in a folder Codex hadn't seen, `~/.codex/config.toml`
  gained `[projects.'<cwd, lower-cased>'] trust_level = "trusted"`. It happened with
  `danger-full-access` + `never` and with `workspace-write` + `untrusted` (after an accepted
  approval). With `danger-full-access` + `untrusted` (Ask first since decisions/0009), an accepted
  `apply_patch` edit wrote it too, in a thread that ran no command (a probe, 2026-12-20). A turn with
  no command (`read-only`) and `thread/start` alone (five sandbox and approval
  combinations, one with a per-thread `config.projects` override) left the file alone. In probes on
  2026-12-21 (Git repositories, throwaway homes) `thread/start` alone was enough in Full access and
  Ask first. For a linked worktree the entry named the repository's main folder, so a project's
  worktrees share one. Read only never wrote it, also when it ran a command, so a second opinion
  (M4.7) leaves none. Codex writes it, not Mythra, but it breaks CODEX-005's "config.toml stays
  byte-identical" in shared mode.
- Handling: Mythra still never writes the file. In shared mode the session stamps config.toml (size
  and mtime) before each turn and reports a diagnostic when Codex changed it. Codex doesn't write when
  it's told how far the folder is trusted, and either of these does that: `-c
  projects.<path>.trust_level="trusted"` on the app-server's command line (the plain path, without
  quotes; one with a dot in it can't be given), or `projects.<cwd>.trust_level`, `trusted` or
  `untrusted`, in the `config` of `thread/start`. The recording script uses the first. The adapter uses
  neither yet: "trusted" for every thread would beat an "untrusted" the user set themselves, so what
  Mythra should say is Morgan's decision. At Ask first the trust also decides which MCP servers Codex
  names, so there a thread starts twice in a folder Codex didn't know (CODEX-072).
- Proof: `plain`, `approval`, `interrupt` and `steer` (read only, Ask first and Full access) were
  recorded with the folder trusted on the command line, and config.toml had the same SHA-256 before
  and after each; the earlier recordings, made without it, each added the entry (removed by hand).
  Unit test of the stamp in `packages/provider-codex/src/units.test.ts`.
- Last known versions: Codex 0.177.1
- Removal condition: Codex stops persisting trust on its own, or the adapter says how far each
  thread's folder is trusted.
- Source: `packages/provider-codex/scripts/record-fixtures.ts`, run on 2026-12-19 and 2026-12-21

### CODEX-049 — Codex reads AGENTS.md from the repo root to the working folder only, capped at 32 KiB
- Status: unverified (Codex docs and its default config; not yet recorded on 0.177.1)
- Seen in: Codex docs ("AGENTS.md"), `project_doc_max_bytes` default
- Symptom: At startup Codex reads `AGENTS.override.md`, else `AGENTS.md`, in each folder from the repo
  root down to the working folder, and joins them. Text past `project_doc_max_bytes` (32 KiB by default)
  is dropped without a warning. Files in folders below the working folder aren't loaded; Codex's base
  prompt tells the model to obey any AGENTS.md whose folder contains a file it touches, so it reads
  those itself. Codex never reads CLAUDE.md (unless the user lists it in
  `project_doc_fallback_filenames`), and doesn't expand `@path` imports.
- Handling: The instructions view marks root and ancestor files `startup`, a shadowed AGENTS.md
  `shadowed`, nested ones `onDemand`, CLAUDE.md `no`, and reports `codexDocOverCap` past 32 KiB. Linking
  keeps the shared text in AGENTS.md, so Codex never depends on an import.
- Proof: `packages/project-config/src/files.test.ts` ("shows AGENTS.md as imported" checks the loads);
  still needed: a recorded turn with a 40 KiB AGENTS.md whose last line holds a marker the model can't
  quote.
- Last known versions: n/a (docs only).
- Removal condition: Codex changes its discovery or default cap.
- Source: `packages/project-config/src/instructions.ts`; Codex docs, "Custom instructions with AGENTS.md".

### CODEX-050 — `tokenUsage.inputTokens` includes the cached input tokens
- Status: active
- Seen in: Codex app-server 0.177.1: in `fixtures/codex/approval.jsonl` the totals after the second
  request are `inputTokens` 39850, `cachedInputTokens` 19824, `outputTokens` 92 and `totalTokens`
  39942, so the cached tokens are inside `inputTokens`.
- Symptom: `thread/tokenUsage/updated` reports cache reads both in `cachedInputTokens` and inside
  `inputTokens`, the OpenAI convention. Taken as-is, the usage estimator prices those tokens twice:
  once as full-price input and once as cache reads.
- Handling: The adapter reports `inputTokens - cachedInputTokens` as `inputTokens` (never below zero),
  the convention `TokenUsage` and `@mythra/usage` use.
- Proof: the `approval.jsonl` replay snapshot in `packages/provider-codex/src/parser.test.ts`
  (`inputTokens` 20026 next to `cachedInputTokens` 19824), and "reports cache reads apart from
  uncached input" in the same file.
- Last known versions: 0.177.1
- Removal condition: Codex reports uncached input on its own.
- Source: `packages/provider-codex/src/items.ts` (`usageEvent`); PROGRESS.md "Voice and usage" follow-up.

### CODEX-051 — A stopped turn leaves its running command alive as a background terminal
- Status: active
- Seen in: Codex app-server 0.177.1 on Windows, in the M1.9 live smoke (`pnpm live:smoke codexStop`):
  `turn/interrupt` ends the turn (`turn/completed` `interrupted`, 365 ms), but the `powershell.exe`
  and `PING.EXE` it was running stayed alive under `codex.exe` for the whole 40 s ping, in `full`
  and in `auto` (workspace-write, `codex-command-runner`) alike. Codex keeps unified-exec processes
  as background terminals on purpose (its TUI ends them with `/clean`).
- Symptom: After Stop, the agent's command keeps running and writing in the checkout while Mythra
  has already ended the turn and freed the writer lease, so a check, a hand-off or the next turn
  can start under it (against I-K3 and I-L2). A turn that ends by itself can leave one too: in
  `steer.jsonl` the model answers the steer and the turn completes while `Start-Sleep 8` still runs.
- Handling: The session remembers the command items each turn starts. When a turn Mythra
  interrupted ends, it calls the experimental `thread/backgroundTerminals/list` and
  `thread/backgroundTerminals/terminate` for the processes those items started (by `itemId`),
  leaving terminals from earlier turns alone, and only then reports `turn.ended`. Bounded at 5 s,
  under the engine's 10 s stop grace; a failure becomes a warning diagnostic, never a retry. What a
  turn leaves running when it ends by itself is left alone, and its card says `cancelled`.
- Proof: "a Stop ends the turn only after the commands it left running are terminated" in
  `packages/provider-codex/src/session.test.ts` (fake app-server with two background terminals, one
  from an earlier turn); `interrupt.jsonl` holds the real list and terminate, after which Codex
  completes the command (`failed`); live, `pnpm live:smoke codexStop` checks the `PING.EXE` it
  recorded is gone.
- Last known versions: 0.177.1
- Removal condition: Codex ends a turn's commands when the turn is interrupted.
- Source: `packages/provider-codex/src/terminals.ts`, `session.ts` (`#endAfterCleanup`).

### CODEX-052 — Image items carry a path, base64, or only a file id
- Status: unverified (the generated 0.177.1 bindings; not yet recorded live)
- Seen in: `packages/provider-codex/src/generated/v2/ThreadItem.ts` and `ImageGenerationItem.ts`
  (codex-cli 0.177.1)
- Symptom: Two thread items hold pictures, in different forms. `imageView {id, path}` names a
  local file the agent looked at; the bytes never cross the wire. `imageGeneration` has `status`,
  `revisedPrompt`, `failure` (e.g. `usageLimitExceeded`), an optional `savedPath`, and either
  `result` (the image as base64) or only `fileId` (a server-side file, nothing to show).
- Handling: On `item/completed`, `imageOf` emits an `image` event: `imageView` as a `path` (the
  engine reads it only when its real path is inside the thread's checkout; otherwise the turn gets
  one notice), `imageGeneration` with a `result` as base64 (a `data:` URL prefix is stripped),
  source `generated`, the revised prompt as caption. A failed generation, or one with only a
  `fileId`, shows nothing but its tool row. `savedPath` is ignored: it may be outside the checkout.
- Proof: "maps imageView and imageGeneration items to image events" in
  `packages/provider-codex/src/parser.test.ts` (frames built from the generated types); still
  needed: a recorded turn with `view_image` and one with image generation.
- Last known versions: n/a (schema only, 0.177.1).
- Removal condition: Codex changes either item's shape (the generated bindings will say).
- Source: `packages/provider-codex/src/items.ts` (`imageOf`); decisions/0007.

### CODEX-053 — Image input: an inline `data:` URL, and only for models that list "image"
- Status: active
- Seen in: `packages/provider-codex/src/generated/v2/UserInput.ts` and `v2/Model.ts` (codex-cli
  0.177.1)
- Symptom: `turn/start` and `turn/steer` take `UserInput[]`. An image is either `{type:"image",
  url}` (or a server `fileId`) or `{type:"localImage", path}`, which makes Codex read a file and
  guess its type from the path. Mythra's blob files are named by digest, with no extension. Each
  `model/list` entry has `inputModalities`; a model without "image" can't read pictures.
- Handling: Images go first, as `{type:"image", url:"data:<mime>;base64,<bytes>"}`, followed by the
  text input (`config.ts` `userInput`), in turns and steers alike. The adapter remembers which
  models leave "image" out of `inputModalities` and reports `capabilities.images: false` for them
  (a model it hasn't listed is assumed to take images); the session refuses images for such a
  model before writing anything.
- Proof: `packages/provider-codex/src/images.test.ts` (fake app-server: the logged `turn/start`
  input, and the refusal for a text-only model).
- Last known versions: 0.177.1 (`inputModalities` recorded in `login.jsonl`, where every model lists
  "image"; a turn with an image not yet recorded).
- Removal condition: none expected; revisit if Codex accepts typed local files.
- Source: `packages/provider-codex/src/config.ts` (`userInput`), `adapter.ts` (`textOnly`).

### CODEX-054 — `account/rateLimits/updated` is sparse and names one metered bucket
- Status: active
- Seen in: `packages/provider-codex/src/generated/v2/AccountRateLimitsUpdatedNotification.ts` and
  `v2/GetAccountRateLimitsResponse.ts` (codex-cli 0.177.1)
- Symptom: The push is a "sparse rolling rate-limit update": clients merge it into the last
  `account/rateLimits/read` or read again, and a null field doesn't clear what was seen. Each
  snapshot carries a `limitId`; the read has the plan's own bucket (`codex`) as `rateLimits` plus
  every bucket in `rateLimitsByLimitId` (per-model quotas). Replacing the display with each push
  would blank a window the push left out, or show a per-model quota as the plan's.
- Handling: `limitsReport(…, "update")` drops a push whose `limitId` is set and isn't `codex`, and
  reports only the windows the push carries; the engine (`apps/engine/src/features/plan-limits.ts`)
  merges updates and lets only a read replace. Per-model buckets aren't shown yet.
- Proof: "a push updates only the windows it carries, and only for the plan's own bucket" and the
  fake app-server push test in `packages/provider-codex/src/limits.test.ts`; the merge in
  `apps/engine/src/features/plan-limits.test.ts`.
- Last known versions: 0.177.1 (recorded: in `plain.jsonl` the push names the `codex` bucket and its
  weekly window; in `usagelimit.jsonl` it carries no window at all).
- Removal condition: none expected.
- Source: `packages/provider-codex/src/account.ts` (`limitsReport`).

### CODEX-055 — A resume sends the developer instructions again
- Status: unverified (the adapter's wire is proven; what Codex keeps in the thread isn't recorded)
- Seen in: M3.6, from `ThreadResumeParams.developerInstructions` in the 0.177.1 bindings
- Symptom: Instructions aren't persisted by Mythra in the thread, so every `thread/resume` carries the
  full `developerInstructions` again, as `thread/start` did. If Codex appends them to the rollout
  instead of replacing the earlier set, a thread resumed n times would hold n copies. A related open
  question: whether an in-place resume (same process, CODEX-011) re-reads an AGENTS.md the user
  edited. The engine reopens the session when a native file changes, so the next run resumes.
- Handling: The adapter sends the engine's blocks once per start or resume and never on a turn; the
  engine sends exactly the current set (each block once) on every open.
- Proof: `packages/provider-codex/src/exactly-once.test.ts` (fake app-server: each block once on
  `thread/start` and on a resume in a new process, none on `turn/start`) and
  `apps/engine/src/features/agent-context.test.ts` (each open and resume gets every layer once).
  Still needed: a recorded resume of a thread opened with instructions, then `thread/read` with
  turns, counting the developer messages; and the same after editing AGENTS.md between turns.
- Last known versions: n/a (not recorded live).
- Removal condition: a recording shows Codex keeps one copy across resumes and re-reads AGENTS.md.
- Source: `packages/provider-codex/src/config.ts` (`threadParams`); `packages/core/src/engine/runner.ts`.

### CODEX-056 — Windows sandbox: commands start in `C:\` when a folder above the working folder is unreadable
- Status: active
- Seen in: Alpha 1 integration QA and the installed beta (2026-12-20), Windows 11, Morgan's
  `[windows] sandbox = "elevated"`; Read only, Ask first and Edit files. Full access runs unsandboxed
  and is fine, and so does Ask first since decisions/0009 (CODEX-060).
- Symptom: Codex runs each command as `powershell.exe -Command '<cmd>'` (Windows PowerShell 5.1)
  under its sandbox account, with the right Win32 working folder. When that account can't read a
  folder above the working folder, PowerShell can't resolve its start location and falls back to the
  drive root. `(Get-Location).Path` prints `C:\`, and every native command it starts (`node`, `git`,
  `rg`) runs in `C:\`. The item's `cwd` and the approval card still name the worktree. Mythra set this
  off: managed worktrees lived in `<state folder>\worktrees`, and the state folder has a protected,
  user-only DACL (0001 §2.7). Codex's sandbox setup grants access to the worktree and the repo's
  `.git`, never to the folders above them. Folders that inherit normally are fine, because
  `CodexSandboxUsers` can already read `~\.mythra` and `%LOCALAPPDATA%` (0001 §2.7). The plain CLI
  does the same: `codex sandbox -P :read-only -C <dir>` in `<protected>\worktrees\wt` printed
  `C:\` from PowerShell and the right folder from `cmd /c cd`, and printed the right folder from
  both in `<open>\worktrees\wt`. So it isn't caused by Mythra's thread or turn parameters.
- Handling: Managed worktrees go beside the state folder, never inside it. `enginePaths().worktrees`
  is `<state folder>-worktrees` (`~/.mythra/code-worktrees`, `~/.mythra/code-beta-worktrees`), and
  the composed engine uses it as its default root. Any settings save also stored the default root, so
  a saved `worktrees.root` that names the old default is read as the new one (`loadSettings`), and
  the next save stores that. The user's sandbox choice is left alone: no mode changes and no extra
  grants. Worktrees made before the fix stay where they are and keep the symptom in sandboxed modes;
  a new thread gets a worktree in the new folder. The copies second opinions read (M4.7) go beside it
  too, in `<state folder>-reviews` (`enginePaths().reviews`). Not handled: the Find run command and title turns
  still run in empty folders under the state folder (`run-find\`, `titles\`). They're read-only and
  shouldn't need a command, but a read there sees `C:\`, not the empty folder.
- Proof: `packages/provider-codex/fixtures/codex/sandboxcwd.jsonl`, recorded with
  `scripts/record-fixtures.ts sandboxcwd`. It's a linked worktree below a user-only folder in Edit
  files mode: the command's `cwd` is the worktree, and it prints `C:\`. `parser.test.ts` replays it.
  `apps/engine/src/worktree-root.test.ts` checks that the composed engine creates a worktree outside
  its state folder, also when saved settings name the old default.
- Last known versions: Codex 0.177.1, Windows PowerShell 5.1, Windows 11 (build 26300)
- Removal condition: a re-recorded `sandboxcwd` prints the worktree. Even then, worktrees stay out of
  the user-only state folder; only the citations go.
- Source: the QA and beta rollouts in `~/.codex/sessions/2026/12/20/`, the `codex sandbox` runs and
  `~/.codex/.sandbox/sandbox.2026-12-20.log` (2026-12-20).

### CODEX-057 — `command/exec` under `workspaceWrite` also makes the app-server's own folder writable
- Status: deferred (the adapter never sends `command/exec`. Reactivate with CODEX-033 and CODEX-034
  if any code starts using it.)
- Seen in: a model-free probe on the PC during the CODEX-056 work (2026-12-20), elevated Windows
  sandbox
- Symptom: The probe sent `command/exec` with `cwd` set to a project folder and an explicit
  `workspaceWrite` policy whose `writableRoots` named only that folder. Codex's sandbox setup still
  used the app-server's own working folder as a write root. Mythra starts the app-server in
  `homedir()`, so the setup helper gave `CodexSandboxUsers` and a capability SID Modify on every
  top-level item of the user profile: 110 items, with `.ssh` skipped and deny ACEs reapplied on
  `.codex`. It was still running after five minutes, and the command never ran. A `turn/start` from
  the same kind of process doesn't do this: its setup covers only the turn's writable roots.
- Handling: Still deferred, but the start folder is now neutral. The app-server starts in an empty
  folder Mythra owns, never the profile or a project: the engine passes `enginePaths().codexServer`
  (`~/.mythra/code-codex-server`, `~/.mythra/code-beta-codex-server`), beside the state folder and
  outside it (CODEX-056); without one the adapter uses `<OS temp>\mythra-codex-server`.
  `prepareServerFolder` creates it and refuses a link or junction, a drive, the home folder and any
  folder above it. Each thread names its own folder: `cwd` on `thread/start`, `thread/resume` and
  `turn/start`. Before anything uses `command/exec`, still check the write roots in the sandbox log
  on a recording.
- Proof: `sandbox.test.ts` ("is Mythra's own empty folder, never the home folder"): the fake
  app-server records its working folder, which must be the adapter's empty folder and not the home
  folder, and a home folder given as the start folder is refused. The original observation is in
  `~/.codex/.sandbox/sandbox.2026-12-20.log` from 06:25:17 UTC: the setup helper starts with `cwd=`
  the profile, then logs "granting write ACE" for each profile item. This change doesn't remove
  grants already made.
- Last known versions: Codex 0.177.1
- Removal condition: a recorded `command/exec` shows the setup touching only the request's writable
  roots.
- Source: the CODEX-056 investigation (2026-12-20).

### CODEX-059 — A command comes quoted for a POSIX shell, even on Windows
- Status: active
- Seen in: the Alpha 1 QA pass (command cards showed doubled backslashes), and in the recorded
  `approval` and `interrupt` fixtures (codex-cli 0.177.1, Windows)
- Symptom: `commandExecution.command` and the `command` of `item/commandExecution/requestApproval`
  are one string quoted for a POSIX shell, whatever the platform. On Windows that is the PowerShell
  wrapper, with the program path in double quotes and every backslash escaped, and the script in
  single quotes, or in double quotes when it has single ones of its own:
  `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "New-Item -ItemType File
  -Path 'hello.txt'"`. The JSON is fine; the doubling is the shell quoting, so
  shown as is it reads as doubled backslashes. `cwd` is a plain path, and
  `commandActions[].command` holds the script without the wrapper.
- Handling: `command.ts` parses the POSIX quoting: single quotes are literal; inside double quotes
  a backslash escapes only `\`, `"`, `$`, `` ` `` and a newline; an unquoted backslash stays, as in
  a Windows path. A shell wrapper (`powershell`, `pwsh`, `bash`, `sh`, `zsh` or `cmd`, with
  `-Command`, `-c`, `-lc` or `/c` before its last word) shows as its script, the way the user would
  type it at that shell. Any other command shows its words, quoted only where needed. Quotes that
  don't close leave the string unchanged. This applies to the tool card (`command.cmd`), the title
  fallback and the approval prompt's `command`; the legacy `execCommandApproval` argv gets the
  same.
- Proof: the recorded `approval` and `interrupt` fixtures replay to pinned events showing `New-Item
  -ItemType File -Path 'hello.txt'` and `Start-Sleep -Seconds 60` (`packages/provider-codex/src/
  parser.test.ts`, "recorded fixtures"), and the contract suite replays both through the fake
  app-server. The parser case "shows a command as typed, not as Codex quotes it for a POSIX shell"
  covers `pwsh` with flags, `zsh -lc` with a quoted quote, a plain program with a quoted path, and
  quotes that don't close.
- Last known versions: 0.177.1 (Windows, recorded).
- Removal condition: Codex reports the command as an argument list, or as the script it runs.
- Source: `packages/provider-codex/src/command.ts`; `items.ts` (`toolStarted`, `displayCommand`);
  `approvals.ts`.

### CODEX-058 — Reasoning summary parts stream with no break between them
- Status: active
- Seen in: the Alpha 1 QA pass (codex-cli 0.177.1); the shape is
  `packages/provider-codex/src/generated/v2/ReasoningSummaryTextDeltaNotification.ts`
- Symptom: `item/reasoning/summaryTextDelta` carries `summaryIndex`, the summary part a delta
  belongs to, but no separator: a new part's first delta follows the last part's text directly
  ("…first.**Planning the edit**"). The parts only came apart once the item completed, because the
  completed `reasoning` item lists them in `summary[]`, which Mythra joins with a blank line.
- Handling: The parser remembers each reasoning item's last `summaryIndex`. A delta for a later
  part starts with a blank line, so the streamed text matches the completed text. The memory is
  dropped when the item completes or the turn ends.
- Proof: parser case "starts each reasoning summary part on its own paragraph while streaming"
  (`packages/provider-codex/src/parser.test.ts`). Still needed: a recording of a turn whose
  reasoning summary has several parts.
- Last known versions: 0.177.1 (seen live; not yet in a recording).
- Removal condition: Codex sends the separator itself, or an event that marks a new part.
- Source: `packages/provider-codex/src/items.ts` (`SummaryParts`); `parser.ts`.

### CODEX-060 — An approved command still runs in the sandbox, so it can't write outside the checkout
- Status: active
- Seen in: probes on the PC (2026-12-20), codex-cli 0.177.1, Windows 11, Morgan's
  `[windows] sandbox = "elevated"`. Other platforms not checked.
- Symptom: With `approvalPolicy: untrusted` and a `workspaceWrite` sandbox (Ask first until
  decisions/0009), Codex asked before `New-Item -ItemType File -Path '<a folder outside the
  project>\from-codex.txt'`. Mythra allowed it, and the command still ran inside the sandbox.
  PowerShell failed with "Access to the path ... is denied" (exit 1), and Codex didn't run it again
  outside the sandbox. No approval answer can lift the sandbox for one command. The decisions are
  `accept`, `acceptForSession`, `acceptWithExecpolicyAmendment`, `applyNetworkPolicyAmendment`,
  `decline` and `cancel`, and the amendment saves a rule in the user's Codex rules (CODEX-040). Only
  the model can ask for an unsandboxed run (`sandbox_permissions: "require_escalated"` on
  `exec_command`), and it didn't. Separately, `untrusted` asked before a plain
  `Get-Content README.txt` with either sandbox, so on Windows reads ask too.
- Handling: Ask first sends `untrusted` with no sandbox: `sandbox: danger-full-access` on
  `thread/start` and `thread/resume`, and `sandboxPolicy: dangerFullAccess` on every `turn/start`.
  Its `enforcement` is `approvalOnly`. Codex still asks before every edit, inside the project too, and
  before every command its rules don't allow. What the user allows runs with their account's full
  access, as in Claude Code's Ask first. Read only and Edit files keep their sandbox, and the
  writable-root guard (CODEX-032) has nothing to check for Ask first.
- Proof: `packages/provider-codex/fixtures/codex/askfirst.jsonl`, recorded with
  `scripts/record-fixtures.ts askfirst`. Codex asks before an `apply_patch` edit in the project and
  before a `New-Item` into a folder beside it. Both are allowed, and the command exits 0.
  `parser.test.ts` ("askfirst: Ask first asks before each change...") checks the recording against
  the adapter's Ask first mapping and its events, and fails if Ask first gets a sandbox again.
  `sandbox.test.ts` checks that Ask first has no roots to guard, also in the home folder. The run that
  failed under the old mapping was a probe and isn't committed.
- Last known versions: Codex 0.177.1 (Windows, recorded)
- Removal condition: Codex runs an approved command outside the sandbox, or an approval answer can
  ask for that, and Ask first should be sandboxed again. Re-record `askfirst` with that mapping and
  check the write outside the project.
- Source: the probes and the `askfirst` recording (2026-12-20); decisions/0009.

### CODEX-061 — Codex's `mention` input names an app or a plugin, not a file
- Status: active
- Seen in: the generated 0.177.1 bindings and the codex-cli 0.177.1 binary (2026-12-20), while
  building @ file mentions (M3.29).
- Symptom: `UserInput` has `{ type: "mention", name, path }` next to `text`, `image` and `skill`,
  which looks like the place for a file the user mentioned. The binary describes it as a "structured
  mention target such as app://<connector-id> or plugin://<plugin-name>@<marketplace-name>", and the
  model is told that a user tags a plugin as `[@plugin-name](plugin://…)` and an app as
  `[$app-name](app://…)`. A file path in a `mention` item isn't what Codex expects.
  `text_elements` only mark spans for a UI to draw and don't change what the model reads.
- Handling: a mentioned file stays `@path` (or `@"path"`) in the one `text` input, with
  `text_elements: []`, relative to the thread's working folder, which is the turn's `cwd`. The model
  reads the path and opens the file itself. The adapter never sends a `mention` item for a file.
- Proof: `packages/provider-codex/src/mentions.test.ts` checks against the fake app-server that a
  message with two mentions, one with a space in its path, reaches `turn/start` as one `text` input
  with no `mention` item. No live turn was run (a short Codex session can interrupt the user's
  background memory jobs).
- Last known versions: Codex 0.177.1 (generated bindings and binary strings).
- Removal condition: Codex documents a file mention input that reads the file into the turn; then
  re-check whether it's worth using, with a recording.
- Source: `packages/provider-codex/src/config.ts` (`userInput`), `src/generated/v2/UserInput.ts`.

### CODEX-062 — Codex bills an API key through a model provider of Mythra's, beside the sign-in
- Status: active
- Seen in: a loopback recording (2026-12-21), codex app-server 0.177.1 on Windows 11, a throwaway
  `CODEX_HOME`, a decoy key and a local stand-in for OpenAI's API; nothing left the machine.
- Symptom: Codex keeps one sign-in per `CODEX_HOME`, and `account/login/start { apiKey }` would
  replace the user's ChatGPT sign-in (CODEX-003). A thread can instead name a `model_providers`
  entry in its own `config` override, whose `env_key` names the variable that holds the key, with
  `wire_api: "responses"`. Codex then sends the key as the bearer, with no `chatgpt-account-id`
  header, to that `base_url`'s `/responses`, with `store: false` and
  `include: ["reasoning.encrypted_content"]`, and `thread/start` answers `modelProvider:
  "mythra-openai"`. `account/read` keeps reporting the home's own sign-in: in the throwaway home it
  said signed out, and the keyed thread still ran. `model/list` returned the bundled list.
- Handling: `createCodexBillingAdapter` keeps the sign-in adapter as it was and adds a keyed one
  with its own app-server process. `MYTHRA_OPENAI_API_KEY` is in that process's environment only,
  read from the keychain entry `codex-api-key` at each start (decisions/0011), and every keyed
  thread's config names `mythra-openai` (never a built-in id, CODEX-025) at OpenAI's Responses API.
  Mythra never runs `codex login`, never calls `account/login/start` or `account/logout`, and never
  writes `auth.json` or `config.toml`. The thread's auth is the key's (a hash, never the key); a
  thread the keyed process opens on another provider is refused before `turn/start`, and every
  billed request checks that the key is still the one the session opened with, as OpenRouter's
  route does (OPENROUTER-005). Detection checks the key with one free `GET /models`: a 401 or 403
  shows the key as rejected, and the model list keeps only the models the key may use. No key
  saved: "needs your key", and nothing starts. The key reports no plan limits (CODEX-028).
- Proof: `packages/provider-codex/fixtures/openai-key/loopback.jsonl` and `loopback-upstream.json`,
  recorded with `node packages/provider-codex/scripts/record-openai-key.ts` (loopback only, never a
  real API call): Mythra's key check and Codex's two `/responses` calls each carried the key as the
  bearer. `openai-key.test.ts` replays the recording and checks against the fake app-server the
  routing params, the key only in the keyed process's environment (`OPENAI_API_KEY` emptied), no
  account or login calls, the sign-in path as before, no fallback without a key, a rejected key,
  and the refusal. Without the routing the tests fail.
- Last known versions: Codex 0.177.1
- Removal condition: Codex supports choosing the credential per thread.
- Source: `packages/provider-codex/src/openai/adapter.ts`, `src/route.ts`

### CODEX-063 — On the key, ChatGPT services stay off and commands see the key blank
- Status: active
- Seen in: the same recording (CODEX-062).
- Symptom: The app-server's environment reaches every command the agent runs (CODEX-031), so the
  key's variable would be readable by the agent. Connectors (apps) and remote plugins belong to the
  ChatGPT sign-in, and memory generation would make model calls of its own on the key, unseen.
- Handling: Each keyed thread's config sets `shell_environment_policy.set.MYTHRA_OPENAI_API_KEY =
  ""`, which Codex merges into the user's own policy, as OpenRouter does (OPENROUTER-001), and turns
  off `features.apps`, `features.remote_plugin`, `apps._default.enabled` and
  `memories.generate_memories`. OpenAI's hosted `web_search` stays: the key can use it.
  A plugin installed on the ChatGPT account isn't covered: `features.remote_plugin` on a thread
  doesn't keep it out, so its MCP server starts and its tools run (an offline probe, 2026-12-22). Only
  at Ask first does something else keep it out (CODEX-072).
- Proof: the recorded command printed `KEY=[]`; the requests carried `exec_command`, `write_stdin`,
  `apply_patch`, `view_image`, `tool_search` and `web_search`. `openai-key.test.ts` checks the
  thread config; without the blanking it fails.
- Last known versions: Codex 0.177.1
- Removal condition: Review on each Codex upgrade; a new ChatGPT-only service needs the same.

### CODEX-064 — A thread changes billing on resume only when the resume names the provider
- Status: active
- Seen in: the generated 0.177.1 bindings (`thread/resume` takes `modelProvider`), and the fake
  app-server (M3.32).
- Symptom: A resumed thread keeps the model provider it ran on. A thread run on the key and
  continued on the sign-in would still name `mythra-openai`, which the sign-in's process doesn't
  define; a sign-in thread continued on the key would keep billing the sign-in.
- Handling: The keyed process names `mythra-openai` on every resume (its route). The sign-in's
  adapter names Codex's built-in `openai` when it resumes a thread that ran on `mythra-openai`
  (`adopt`). If the reply still names another provider, the session bills nobody and the turn is
  refused (CODEX-024). Not checked: whether OpenAI accepts encrypted reasoning carried from one
  billing to the other.
- Proof: `openai-key.test.ts` "moves a thread between the key and the sign-in on resume".
- Last known versions: Codex 0.177.1
- Removal condition: Codex keeps one thread's history apart from the credential that pays for it.
- Source: `packages/provider-codex/src/adapter.ts` (`adopt`), `src/openai/adapter.ts`

### CODEX-069 — Codex needs an approval for Mythra's own tools too, everywhere but in Full access
- Status: active
- Seen in: the acceptance demo on the PC (M4.9, 2026-12-21): an attempt in Edit files had finished, and
  its Receipt said "The agent didn't file a report for this run".
- Symptom: Codex wants an approval before it uses an MCP tool, also one of a server that came in the
  thread's own `config`. In Read only (`never`) it refuses the call itself: "MCP tool call requires
  approval, but approval policy is never". In Ask first and Edit files it sends the question of
  CODEX-070, which Mythra refused, and the model read "user rejected MCP tool call". So in three of the
  four levels no agent on Codex could file its report, delegate, or use any other `mythra_*` tool.
- Handling: The `mythra` entry each thread gets says `default_tools_approval_mode: "approve"`, so Codex
  uses these tools without asking, as Claude Code may (subagents.md §2.2). Where one of them needs the
  user, the engine asks. The user's own servers never get this from Mythra; at Ask first each of their
  tools asks (CODEX-072).
- Proof: `mcptools.jsonl`, the installed Codex in Read only, Ask first and Edit files: `parser.test.ts`
  "Mythra's own tools run at every access level, with no question", which also checks that the
  recording is what the adapter sends today. `session.test.ts` "puts every setting in the thread and
  turn params".
- Last known versions: Codex 0.177.1
- Removal condition: Codex trusts a server that the client adds to a thread.
- Source: `packages/provider-codex/src/config.ts` (`mcpServersConfig`)

### CODEX-070 — The question about an MCP tool is an elicitation, with answers of its own
- Status: active
- Seen in: the recording of CODEX-069 (2026-12-21), with an MCP server in the home's own `config.toml`
- Symptom: In Ask first and Edit files, Codex asks before it uses a tool of the user's own MCP servers
  (which ones: CODEX-071, CODEX-072). The question isn't one of the `requestApproval`
  methods but `mcpServer/elicitation/request`, a form with no fields and `_meta.codex_approval_kind:
  "mcp_tool_call"`. Mythra refused it as unknown (CODEX-008), so what Codex asks about worked in Full
  access only, and the user was never asked. The answer has a shape of its own too: `{ action, content,
  _meta }`, not `{ decision }`. `_meta: { persist: "always" }` saves `approval_mode = "approve"` for the
  tool in the user's `config.toml`. `cancel` ends only the call: the model reads "user cancelled MCP tool
  call" and goes on.
- Handling: It's shown like any other approval, with Codex's own sentence (which names the server and
  the tool) and what the tool would get. The answers are Allow once, Allow for this session (`persist:
  "session"`; at Ask first Mythra remembers it, CODEX-072) and Deny. "Always" isn't offered
  (CODEX-005), nor is `cancel`, which looks like "Deny and
  stop" and doesn't stop. An elicitation of any other kind, such as a form or a link from the server
  itself, is still refused.
- Proof: `mcptools.jsonl`: the installed Codex took each answer. `parser.test.ts` "a tool of the user's
  own asks first, and Codex takes each answer". "Always" and `cancel` were tried in a throwaway home
  against the same stand-in, and so was the session answer in Edit files: Codex didn't ask again.
- Last known versions: Codex 0.177.1
- Removal condition: Codex asks about MCP tools with an approval method of its own.
- Source: `packages/provider-codex/src/approvals.ts` (`TOOL_ANSWERS`)

### CODEX-071 — A tool that calls itself harmless runs without a question, in Read only too
- Status: active
- Seen in: the acceptance demo on the PC (M4.9, 2026-12-21): Codex used a tool of the user's own in Ask
  first, and nobody was asked.
- Symptom: Codex believes what an MCP tool says about itself. One with `readOnlyHint: true`, or with
  `destructiveHint: false` and `openWorldHint: false` together, runs unasked in Read only, Ask first and
  Edit files. So does one with `approval_mode = "approve"` in the user's `config.toml`, even if it says
  that it's destructive. The sandbox doesn't cover them: an MCP server is a process of its own, or a
  service. On the PC that was three in four of the user's tools: most of those from ChatGPT's apps, and
  `js` of the Codex app's `node_repl`, which runs any JavaScript. A second opinion got all of them,
  while the app says that it can only read.
- Handling: A session that may only read (`OpenOptions.readsOnly`, a second opinion) starts without the
  user's MCP servers, ChatGPT's apps, plugins, web search and image generation. No setting turns off
  all servers, so `config/read` names them (the user's and a trusted project's; it takes about 10 ms and
  starts none) and the thread's `config` turns off each. If Codex doesn't say which there are, nothing
  starts. The answer has the servers' `env` in it, so it's kept out of recordings. A thread at Ask first
  asks about each use (CODEX-072, decisions/0016). In Read only and Edit files a thread's tools stay as
  Codex has them.
- Proof: `readsonly.jsonl`, the installed Codex in Read only and then as a second opinion:
  `parser.test.ts` "a tool that calls itself harmless runs unasked, and a second opinion doesn't have
  it". `session.test.ts` "a second opinion starts without the user's own MCP servers, apps and
  plugins". A probe with seven labels at the four levels, and one with a thread before and after the
  second opinion in the same app-server: both threads had the servers, and it had none. Nor did it get a
  plugin of the ChatGPT account, not even one that arrived late (offline probe, 2026-12-22).
- Last known versions: Codex 0.177.1
- Removal condition: Codex can start a thread without the user's MCP servers, or asks about every tool.
- Source: `packages/provider-codex/src/config.ts` (`readingConfig`), `own-tools.ts`, `runtime.ts`
  (`ownConfig`)

### CODEX-072 — No one setting makes Codex ask about every MCP tool, and it remembers no answer then
- Status: active
- Seen in: offline probes with 0.177.1 in throwaway homes, against a stand-in for ChatGPT's backend
  (2026-12-22), for "Ask first means ask" (decisions/0016)
- Symptom: `default_tools_approval_mode = "prompt"` makes Codex ask before each use of a tool, whatever
  the tool says about itself. But:
  - The mode nearest to a tool counts: its own `approval_mode`, then its server's or app's, then
    `apps._default`. One of them that says `auto` or `writes` leaves it to the tool's own word again.
  - No setting covers every tool. `apps._default` is for ChatGPT's apps only, and not for one that has
    a mode of its own. A server's mode goes under `mcp_servers.<name>`, a plugin's server under
    `plugins.<id>.mcp_servers.<name>`. Naming a server that isn't there keeps the thread from starting
    ("invalid transport"), and naming an app turns it on unless it says otherwise.
  - Plugins of the ChatGPT account aren't in the config. Codex downloads them by itself, at any time,
    and one that arrives while a thread is open joins it. `plugin/installed` names them (without a
    network it takes a minute to say it knows none), and no quick call says which servers one brings.
  - In a folder Codex doesn't know, `config/read` leaves out the servers the project itself brings. An
    Ask first thread that starts there makes the folder trusted (CODEX-048), and the thread has them.
  - The question offers to remember nothing (no `persist`), and Codex takes "for this session" as a
    plain yes: it asks again the next time.
- Handling: At Ask first, and only there, the thread's `config` says `prompt` for each of the user's
  servers (`config/read`), for each server of each plugin that's on (from the plugin's files, where
  Codex reads them too), for ChatGPT's apps, and wherever one of them has an `auto` or `writes` of its
  own. `approve`, which the user can only have set themselves, stays; what a plugin's maker allowed
  doesn't. `plugins._default.enabled = false` keeps every plugin that isn't named out of the thread, so
  one that arrives later can't join it: it's there from the next time the thread is opened. A thread on
  OpenRouter or an API key names no account plugins (CODEX-063), so it has none. After a new thread has
  started, the config is read again, and if the project's servers have shown up, the thread starts once
  more with them named; the first was never used, and Codex keeps nothing of it. "Allow for this
  thread" is offered all the same: Mythra remembers the tool as long as the session lasts, and gives the same answer when Codex asks again. The same tool of another app, or of another
  account in it, is another tool. If Codex can't tell its config, nothing starts; if it can't name the
  account's plugins within 15 s, the thread goes without them.
- Proof: `asktools.jsonl`, the installed Codex at Ask first in a folder it didn't know, with a server of
  the user's, one of the project's, an account plugin and a ChatGPT app, each of whose tools says it
  only reads. `own-tools.test.ts` plays it through the adapter ("at Ask first every tool of the user's
  own asks, unless they allowed it") and checks that the recording is what the adapter sends today;
  the tests beside it hold the rules above. `mcptools.jsonl` has Mythra's own tools in the same thread,
  unasked (CODEX-069). `openrouter.test.ts` "asks about the user's own tools at Ask first, and goes
  without the ChatGPT account's".
- Last known versions: Codex 0.177.1; `plugins._default` is in the source of 0.177.0 too
- Removal condition: Codex has one setting that makes a thread ask about every MCP tool.
- Source: `packages/provider-codex/src/own-tools.ts`, `plugins.ts`, `start.ts`, `approvals.ts`
  (`toolKey`), `session.ts` (`#answered`)

## The user's own Codex home

### CODEX-067 — A saved thread starts Codex's memory jobs, and stopping the app-server cuts them off
- Status: active
- Seen in: the user's own home on the PC (2026-12-20: short test sessions left three jobs behind), then
  probes with 0.177.1 in throwaway homes against a stand-in (M2.3, 2026-12-21)
- Symptom: With memories on in the home's `config.toml`, a thread that is saved makes the app-server
  start background jobs for the whole home, which go through earlier sessions and write notes about
  them. They run inside that app-server. Mythra stops it 10 s after the last session closes, and a job
  it cuts off stays `running` in the home's memory database: the three from 2026-12-20 were still
  marked so a day later, long after their one-hour leases. Turning memories off for one process or one
  thread doesn't help. With `--disable memories`, `-c features.memories=false`, `-c
  memories.generate_memories=false` (or that setting on the thread) and `-c
  memories.use_memories=false`, a saved thread still started the job that merges the notes.
- Handling: What Mythra asks on the side (a thread's title, Find run command) runs in an `ephemeral`
  thread, which Codex neither saves nor starts a job for. A thread the user works in has to be saved,
  so it starts Codex's jobs like any Codex session does. The recording script uses ephemeral threads
  only, and what needs a saved one is recorded in a throwaway home.
- Proof: `session.test.ts` "starts a one-off session ephemeral, so it isn't saved to the user's Codex
  history" and `apps/engine/src/features/titles.test.ts`. The four paid turns of M2.3 ran in the user's
  home and left its memory jobs and its saved sessions as they were.
- Last known versions: Codex 0.177.1
- Removal condition: Codex finishes or hands over a job when its app-server is told to stop, or has a
  setting that keeps a saved thread from starting one.
- Source: `packages/provider-codex/src/adapter.ts` (`params.ephemeral`), `supervisor.ts` (`idleMs`)

### CODEX-068 — Codex colours its log, even into a pipe
- Status: active
- Seen in: Codex 0.177.1 on the PC (M2.3's `crash` recording)
- Symptom: The app-server's stderr is full of terminal colour codes although it isn't a terminal. When
  Codex exits during a turn, the message the user reads is the last line of that log, so it showed
  them as stray characters around the words.
- Handling: `exitMessage` takes the codes out before it quotes the line.
- Proof: `parser.test.ts` "crash: the turn fails with Codex's last words, and the resumed thread
  replays nothing", on the log lines recorded in `crash.jsonl`.
- Last known versions: Codex 0.177.1
- Removal condition: Codex logs plain text when stderr isn't a terminal.
- Source: `packages/provider-codex/src/items.ts` (`exitMessage`)

## Usage history

### CODEX-065 — Rollouts record usage two ways, forks replay their parent, and old ones are compressed
- Status: active
- Seen in: this PC's Codex rollouts (2026-12-21): 495 `.jsonl` files (7.9 GB) and 327
  `archived_sessions/*.jsonl.zst` (2.5 GB compressed, 5.4 GB raw), Codex 0.1xx to 0.177.1.
- Symptom: Recent rollouts write a `token_usage_record` per model response, with its `response_id`;
  older ones only have `event_msg` `token_count` events whose `total_token_usage` is a running total
  (repeated unchanged several times, sometimes with `info: null`). A file can hold both. Counts
  follow OpenAI's convention: cached input is inside `input_tokens` and reasoning inside
  `output_tokens`. A forked thread or a sub-agent (0.148, 0.149) starts its file with its parent's
  history, re-stamped with the fork's own time, before its first `turn_context`. `session_meta`
  names the model provider: Mythra's OpenRouter route, a local one (`oss`, LM Studio, Ollama), or
  OpenAI. Archived rollouts may be zstd-compressed; one decompresses to 1.3 GB.
- Handling: The usage history counts `token_usage_record` by response id. A file's `token_count`
  events count only until its first record: a repeated total is skipped, and each step uses
  `last_token_usage` (else the growth of the total). In a fork, nothing counts before its first
  `turn_context` or before the fork's time. Uncached input is input minus cache reads and writes;
  output keeps reasoning, which is also shown on its own. A local model provider is left out
  (LM Studio is out of the history), and an OpenRouter one counts as OpenRouter. `.zst` files are
  stream-decompressed (Node's zstd) and read whole when they change; plain files resume from a
  cursor checked by a hash of the bytes before it.
- Proof: `packages/usage/src/history/fixtures/codex-*.jsonl` (scrubbed, invented ids) in
  `scan.test.ts`: records win over counts, a repeated total adds nothing, the fork's replay adds
  nothing, OpenRouter and LM Studio rollouts, and a `.zst` copy (compressed in the test) reads the
  same as the plain file.
- Last known versions: Codex 0.177.1
- Removal condition: none while Mythra reads Codex's rollouts for usage. Re-check when the rollout
  format changes.
- Source: `packages/usage/src/history/codex-log.ts`, `scan-file.ts`

### CODEX-066 — A sub-agent writes its own rollout under its own id; no rollout says a key paid
- Status: active
- Seen in: this PC's Codex rollouts (2026-12-21), Codex 0.115 to 0.177.1: 221 sub-agent rollouts in
  December 2026, all started by another app (Mythra pins Codex's own sub-agents off, CODEX-006), and
  rate-limit snapshots in 822 files.
- Symptom: A sub-agent's rollout has its own thread id in `session_meta.id`; `session_id` is the
  session at the top that started it, also named by `parent_thread_id` and
  `source.subagent.thread_spawn.parent_thread_id` (with its `depth`). Each of its
  `token_usage_record`s has `thread_id` the sub-agent's and `session_id` the top session's. So a
  sub-agent's requests look like another session's. On who paid: a plan session's `token_count`
  events carry `rate_limits` with a `plan_type` ("plus", "pro", "prolite"), but plan sessions also
  log `rate_limits: null` (199 events in 0.115, single ones in 0.136 and 0.147) and
  `plan_type: null` (0.151), so a missing plan doesn't mean a key. `model_provider` is `openai` for
  the sign-in and a key alike; only Mythra's own key route names `mythra-openai` (CODEX-062).
- Handling: The usage history stores each session's root (from `session_meta`, or from a record
  whose `session_id` differs from its `thread_id`), and a sub-agent's requests take the Mythra turn
  of their root session, so a key-billed turn's sub-agents count as the key. A rollout on
  `mythra-openai` counts as the key. Any other Codex use outside Mythra counts as plan use, and the
  Usage page says its logs don't say whether a key paid.
- Proof: `packages/usage/src/history/fixtures/codex-subagent.jsonl` (scrubbed, invented ids) in
  `scan.test.ts`: the sub-agent's request names its root, a thread at the top names none, and a
  `mythra-openai` rollout is the key's. `usage-history.test.ts` counts a key-billed turn's
  sub-agent as API-key spend on that turn's thread.
- Last known versions: Codex 0.177.1
- Removal condition: none while Mythra reads Codex's rollouts for usage. Re-check when the rollout
  format changes, or when Codex logs who paid.
- Source: `packages/usage/src/history/codex-log.ts`, `billing.ts`,
  `apps/engine/src/features/usage-history-read.ts`

### CODEX-073 — A sub-agent of Codex's own is reported as an item that is over at once
- Status: active
- Seen in: offline recording with 0.177.1, with Mythra's pins taken out (2026-12-22)
- Symptom: When Codex starts a sub-agent, the parent's thread gets a `subAgentActivity` item with
  `kind: "started"` that starts and completes in the same moment, while the agent works on in a thread of
  its own (`agentThreadId`), whose events Mythra doesn't follow (CODEX-014). Its end is another item, with
  `kind: "completed"` or `"interrupted"` and an id of its own. Shown as they come, one agent is two tool
  calls that took no time. The older `collabAgentToolCall` is also used for waiting and messages.
- Handling: Mythra's pins keep these from happening (CODEX-006). If one starts anyway, it has one
  `subagent` row, named after the last part of its `agentPath`, from "started" to its end or the turn's.
  Of the older calls only `spawnAgent` counts as an agent. The UI marks the row as run by the provider
  itself, as for CLAUDE-082.
- Proof: `nativeagent.jsonl` (`record-loopback.ts nativeagent`) in `parser.test.ts` ("an agent Codex starts
  itself has one row for as long as it works").
- Last known versions: Codex 0.177.1
- Removal condition: none while Codex can run sub-agents of its own.
- Source: `packages/provider-codex/src/native-agents.ts`

## Updating Codex

### CODEX-074 — `codex update` installs beside the running version, but may change PATH and waits for ever
- Status: active
- Seen in: codex.exe 0.177.1 and its installer script (`https://chatgpt.com/codex/install.ps1`), both read on
  2026-12-22 and never run; this PC's standalone install.
- Symptom: `codex update` downloads and runs the installer script. The script checks the download's SHA-256, puts
  the release in `CODEX_HOME/packages/standalone/releases/<version>`, then points the `current` junction there, so
  a running app-server keeps its files. It writes neither config.toml nor auth.json. But it waits for another
  install's lock without a limit, and when the first `codex` on PATH belongs to npm, it puts its own folder
  first on the user's PATH for good.
- Handling: Run it with a time limit (10 minutes), with `CODEX_NON_INTERACTIVE=1`, and with the install's own
  folder first on the child's PATH, so the script finds nothing to change. Running agents may finish.
- Proof: `packages/provider-codex/src/updates.test.ts` (the command, its PATH, side by side);
  `apps/engine/src/features/program-updates.test.ts` (the limit, agents that go on). No real update was run.
- Last known versions: Codex 0.177.1
- Removal condition: Mythra no longer updates Codex. Re-read the script when Codex's install layout changes.
- Source: `packages/provider-codex/src/updates.ts`

### CODEX-075 — `codex update` can't tell npm's install when it isn't started by npm's launcher
- Status: active
- Seen in: codex.exe 0.177.1 (its texts and environment variables, 2026-12-22)
- Symptom: npm's launcher sets `CODEX_MANAGED_BY_NPM` and starts the native program. Mythra runs that program
  itself (CODEX-030), so its `codex update` ends with "Could not detect the Codex installation method. Please
  update manually".
- Handling: Read the way of installing from the program's real path, and run npm, Homebrew or WinGet directly;
  `codex update` only for Codex's own installer. The newest version is `tag_name` in
  `https://releases.openai.com/codex/channels/latest`, npm's `latest` tag, or Homebrew's cask.
- Proof: `packages/provider-codex/src/updates.test.ts` with `fixtures/codex/update.json`: each layout's command, and
  that text in plain words. The fixture's lines are the program's texts, not a recording.
- Last known versions: Codex 0.177.1
- Removal condition: `codex update` knows every install by itself.
- Source: `packages/provider-codex/src/updates.ts`

### CODEX-076 — Codex can't ask the user a question outside its plan mode
- Status: active
- Seen in: codex-cli 0.177.1 (offline, a stand-in model server, 2026-12-22)
- Symptom: `request_user_input` answers the model "request_user_input is unavailable in Default mode" at every
  access level, and some models aren't offered it at all. Mythra never uses Codex's plan mode, so no Codex
  agent could ask anything. An older recording hid this: the feature was on in its `config.toml`.
- Handling: `features.default_mode_request_user_input = true` in each thread's own `config`, beside the
  delegation pins. Codex then asks at every access level, with several questions in one request. The
  "under development" warning (CODEX-026) stays out of the transcript.
- Proof: `fixtures/codex/question.jsonl` (recorded with nothing in the user's config);
  `packages/provider-codex/src/units.test.ts` ("lets Codex ask the user").
- Last known versions: codex-cli 0.177.1
- Removal condition: Codex offers the tool in its Default mode by itself.
- Source: `packages/provider-codex/src/config.ts`

### CODEX-077 — The ChatGPT plan comes as an id that doesn't match its name
- Status: active
- Seen in: codex-cli 0.177.1 (a live `account/read`, 2026-12-23)
- Symptom: `account/read` and `account/rateLimits/read` give the plan only as `planType`, with no name beside it. The
  $100 Pro is `prolite`, and `pro` is the $200 one, so "ChatGPT (prolite)" was on screen.
- Handling: A table from id to the name Codex's own interface shows (its program holds "Pro 200", "Pro 100", "Pro 500",
  "Business Premium" and the rest, in the order of the ids). An id that isn't in it, or whose name isn't certain
  (`business`), shows as "ChatGPT" alone.
- Proof: `packages/provider-codex/src/recordings.test.ts` on `fixtures/codex/login.jsonl` (recorded with `prolite`);
  `packages/provider-codex/src/units.test.ts` ("the plan's name").
- Last known versions: codex-cli 0.177.1
- Removal condition: Codex reports the plan's name.
- Source: `packages/provider-codex/src/plan.ts`

### CODEX-078 — A resumed thread first repeats all the tokens it ever used
- Status: active
- Seen in: codex-cli 0.177.1
- Symptom: Right after `thread/resume` Codex sends `thread/tokenUsage/updated` with the thread's running total and the
  id of the last old turn. The next turn's total goes on from there. Counted from zero, every resume billed the whole
  conversation again.
- Handling: The session listens before it resumes. Usage that names another turn stays out of the current one and
  reaches the engine as the total to count from.
- Proof: `fixtures/codex/resume.jsonl` (recorded: 132 tokens repeated, then 264); `packages/provider-codex/src/session.test.ts`
  ("passes on what a resumed thread had used before"); `packages/core/src/engine/provider-faults.test.ts` ("bills a
  resumed session only for what it used since").
- Last known versions: codex-cli 0.177.1
- Removal condition: Codex reports usage per turn.
- Source: `packages/provider-codex/src/parser.ts`, `packages/core/src/engine/runner.ts`

### CODEX-079 — A thread's running token total can begin again
- Status: active
- Seen in: code review of 2.0; not recorded live
- Symptom: `tokenUsage.total` (CODEX-018) is a running total, and nothing promises it lives as long as the thread: a
  resume, a compaction or a new process can start it again. Mythra took the last total off it and floored the
  result at zero, so all that was used until the new total passed the old one was lost.
- Handling: A total that is lower than the last one in any count began again, and is counted in full. The next one
  counts from there. Reasoning tokens are counted the same way; before, each update stored their running total.
  A total repeated after a resume is still only the one to count from (CODEX-078). Claude Code's ledger is per result
  (CLAUDE-021) and Cursor reports no usage (CURSOR-009), so neither has a total that could begin again.
- Proof: `packages/core/src/engine/provider-faults.test.ts` ("counts a running total that began again in full"), with
  made-up totals.
- Last known versions: codex-cli 0.177.1
- Removal condition: Codex reports usage per turn.
- Source: `packages/core/src/engine/usage-since.ts`

### CODEX-083 — A resumed thread has forgotten what was allowed "for this session"
- Status: active
- Seen in: codex-cli 0.180.0, offline recording (2026-12-23)
- Symptom: `acceptForSession` and `persist: "session"` last as long as the thread is loaded in an app-server. After a
  `thread/resume` in a new process Codex asks about the same file again, and no request can tell it what was
  allowed before.
- Handling: The session keeps a key for each thing allowed (a hash; the engine saves them with the thread) and a
  resumed one gets them back. When Codex asks about exactly that, it gets the same answer, once: then it remembers
  by itself again, and if it still asks, the user is asked. A key is:
  - a file, by its absolute path. A change is answered only if every file in it was allowed, a moved one under both
    names. A request for a whole folder (`grantRoot`) is always asked.
  - an MCP tool, as in CODEX-072. At Ask first Codex never remembers those, so they're always answered.
  - a command, with its folder, environment, extra permissions, and whether Codex gave a reason: that's the only sign
    of a run outside the sandbox. Only when Codex offers `acceptForSession` for it, which 0.177.1 didn't. Network
    access, input to a running command and the old approval methods are always asked again.
- Proof: `fixtures/codex/allowed.jsonl`, the installed Codex in two processes: `packages/provider-codex/src/own-tools.test.ts`
  ("what was allowed for the session still is after a resume, and nothing more"). The command's key isn't recorded.
- Last known versions: codex-cli 0.180.0
- Removal condition: Codex keeps a thread's approvals across a resume, or takes them in `thread/resume`.
- Source: `packages/provider-codex/src/approvals.ts`, `session.ts` (`#answered`); `packages/provider-kit/src/grants.ts`

### CODEX-084 — `codex login` deletes the sign-in there is before the new one is done
- Status: active
- Seen in: codex-cli 0.180.0, throwaway `CODEX_HOME` with made-up credentials (2026-12-29)
- Symptom: `codex login` (run with `--device-auth`, against a stand-in) removed `auth.json` as it started, so
  cancelling it signs the user out. And a running app-server keeps the sign-in it read when it started.
- Handling: Mythra never runs `codex login`. A `codex app-server` of its own, in the home that sign-in's threads run
  from (Isolated mode's too), gets `account/login/start` with `type: "chatgpt"`. It answers with a page, which the
  engine opens, and leaves `auth.json` alone while it waits. `account/login/completed` ends it; Cancel sends
  `account/login/cancel` and ends the process. Afterwards no process that read the old sign-in serves anything new:
  idle ones stop, and one with a turn stops after it. The page comes back to a fixed port (1455), so another Codex
  sign-in that waits on this computer gets in the way, and the failure says so.
- Proof: `packages/provider-codex/src/sign-in.test.ts` with `fixtures/codex/sign-in.json`. The reply to
  `account/login/start` is as the real app-server gave it, scrubbed; the two `completed` frames are hand-written.
  Live: `auth.json` was unchanged while it waited and after the process ended. No sign-in was completed.
- Last known versions: codex-cli 0.180.0
- Removal condition: `codex login` keeps the old sign-in until the new one is saved, and app-servers read it again.
- Source: `packages/provider-codex/src/sign-in.ts`, `supervisor.ts` (`retireHome`)

### CODEX-085 — A refused sign-in often has no code of its own
- Status: active
- Seen in: Codex's code; not seen live
- Symptom: Codex has the code `unauthorized`, but a request refused with a 401 can come as how it was sent
  (`{"httpConnectionFailed": {"httpStatusCode": 401}}`), and a token that can't be renewed as text ("Your access token
  could not be refreshed because your refresh token was revoked. Please log out and sign in again."). The turn then
  failed like any other.
- Handling: The code, a 401 inside it, and those texts all end the turn with the kind `auth`, so the thread offers
  **Sign in**.
- Proof: `packages/provider-codex/src/sign-in.test.ts` with `fixtures/codex/sign-in.json` (hand-written errors).
- Last known versions: codex-cli 0.180.0 (code)
- Removal condition: Codex reports every refused sign-in as `unauthorized`.
- Source: `packages/provider-codex/src/items.ts` (`turnFailure`)
