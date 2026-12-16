# Mythra Code architecture

## Component map

```text
React webview
  ├─ projects + UI preferences (SQLite-backed cache)
  ├─ thread-scoped Zustand task state
  ├─ virtualized Markdown/event rendering
  ├─ animated model/reasoning power rail
  ├─ signed GitHub release checks + update progress
  └─ Studio: files, review, agents, terminal, checkpoints, worktrees, context, usage, tools, and Git
          │ Tauri IPC (allowlisted commands)
          ▼
Rust desktop host
  ├─ OS credential store (OpenRouter and Experiential Labs keys + optional LM Studio token)
  ├─ isolated Mythra Code app-data/Codex home
  ├─ SQLite/WAL state + audit history
  ├─ JSON-RPC request correlation + timeouts
  ├─ Tauri updater signature verification + installation
  ├─ opt-in LAN link: discovery, TLS, grants, operation journal, event rings
  └─ health-checked child-process recovery
          │ JSONL over stdio
          ▼
Codex App Server
  ├─ ChatGPT browser authentication
  ├─ persisted threads and turns
  ├─ sandbox + approval enforcement
  ├─ opt-in direct child-agent orchestration
  ├─ coding tool loop
  └─ OpenAI, Experiential Labs, OpenRouter, or LM Studio Responses transport
```

Cursor subscription threads bypass App Server and use Cursor Agent's ACP stdio transport.

The control plane and execution plane remain separate. The React view never launches commands directly; it asks the Rust host, which talks to App Server. App Server owns the OS sandbox and pauses on approval requests.

## State ownership

| State | Owner | Location |
| --- | --- | --- |
| Project list | UI/native host | SQLite, with localStorage as immediate cache |
| UI settings, profiles, actions, schedules, and visible prompt | UI/native host | SQLite, with localStorage as immediate cache |
| OpenRouter API key | Native host | OS credential store |
| OpenRouter model catalog | Native host | Live tool-capable `/api/v1/models` response |
| Experiential Labs API key | Native host | OS credential store |
| LM Studio API token (optional) | Native host | OS credential store |
| LM Studio model catalog | Native host | Live `/api/v1/models`, with `/v1/models` compatibility fallback |
| ChatGPT login | App Server | Mythra Code-specific `CODEX_HOME` credential storage |
| Cursor login and model catalog | Cursor Agent | Cursor's browser login and `cursor/list_available_models` ACP extension |
| Threads and rollout history | App Server | Mythra Code-specific `CODEX_HOME` |
| Thread project binding and isolated execution path | UI/native host | SQLite-backed cache; app-managed linked Git worktree |
| Active JSON-RPC requests | Native host | Memory only |
| Active approvals | Thread task store + App Server | Per-thread queue until answered |
| Checkpoint metadata and thread bindings | UI/native host | SQLite-backed cache |
| Checkpoint source snapshots | Native host + Git | Hidden local `refs/openkiwi/checkpoints/*` refs in each project repository |
| Approval/lifecycle audit | Native host | SQLite; secret answers excluded |
| Terminal processes | App Server | Connection-scoped memory |
| Model catalog, usage, MCP and skill inventory | App Server | Refreshed runtime state |
| Device identity key | Native host | OS credential store, with an account per app identifier |
| Paired devices, grants, last-known addresses, hosting switch | Native host | SQLite; nothing secret |
| Remote operation journal and delivery receipts | Native host | SQLite, per device |
| Timeline event rings and live links | Native host | Memory only |
| Another computer's projects, threads, and timelines | `useRemoteStore` (viewer) | Memory only, keyed by device; unsent drafts and the outbox persist |

Mythra Code's private Codex home is under the platform Tauri app-data directory. The native host creates a controlled `config.toml` on first startup and preserves subsequent user-managed skills/MCP configuration. Provider and thread overrides remain explicit.

## Thread history loading

Codex thread history is loaded as a bounded recent window. A metadata-only
`thread/read` and the newest `thread/turns/list` page are requested
concurrently, so a cold open pays the slower latency instead of their sum.
Older pages are requested explicitly from the timeline and prepended with
scroll-height anchoring. The task store keeps the cursor alongside the
transcript so a page cannot be mistaken for a complete history.

If the installed app-server does not support paginated history, Mythra Code
falls back to the existing full `thread/read` request for that runtime. A
deliberate runtime restart clears the compatibility decision so an updated
server is probed again. Claude and Cursor transcripts use SQLite-backed bounded
pages with generation-safe cursors, so incremental writes cannot replace
history that is not currently hydrated in the renderer.

## Thread and turn preparation

Project identity, execution folder and provider conversation history have
different owners. New threads use the selected shared project or isolated
worktree, model, reasoning, permission mode and explicit sub-agent setup.
Existing conversations resume their own provider history.

App-selected instructions are not creation-only. Turn preparation resolves the
current authored prompt, selected skills, learned-preference snapshot and
enabled project instruction files, then supplies the provider-specific system
or developer framing. Explicit replacement and empty snapshots clear earlier
app instructions; omitting them is not equivalent. Codex can use an explicitly
empty base with per-turn developer/system snapshots. Claude and Cursor use their
own adapters and session semantics. Permissions and actual exposed capabilities
are checked at delivery; a running steer does not silently replace its policy.

Managed children use their captured approved setup rather than the visible
parent's current controls. Workflows and scheduled deliveries retain their own
authored-input, timing and cancellation rules. See `useTurnRunner.ts`,
`turnConfig.ts`, `completionPrompt.ts` and
[managed sub-agent conversations](managed-subagent-conversations.md) before
changing context assembly. The [context recommendations](performance/model-context-recommendations.md)
describe candidates and limits; they are not implemented context changes.

## Isolated worktree contract

Project identity and execution location are deliberately separate. `kiwi.threadProjects` keeps a thread grouped under the user-selected source project. `kiwi.threadWorktrees` optionally supplies that thread's execution path, branch, base commit, shared Git directory, lifecycle status, and last applied tree. Model turns, resumptions, terminal commands, file search, diffs, checkpoints, and Git tools resolve through the execution path. A missing or removed worktree never silently falls back to the source folder; the user must recreate it or explicitly continue in shared mode.

The native host creates linked worktrees below Mythra Code's application-data directory. The model sandbox receives the worktree as its workspace plus the repository's shared Git common directory as an additional writable root, which permits normal Git metadata updates without making the user's source worktree writable.

Applying isolated work is a source-state operation, not a commit or merge:

1. refuse while either folder has an active model or command;
2. capture a full safety checkpoint of the shared project;
3. capture the isolated non-ignored source tree through a temporary Git index;
4. calculate the delta since the isolated thread's last applied tree, pinned under `refs/openkiwi/worktrees/<thread>/applied` so Git maintenance cannot discard it;
5. apply that delta to the safety tree in another temporary index;
6. verify the source still matches the safety checkpoint and materialize the result without touching the user's real index, `HEAD`, branch, commits, or ignored files.

Merging is available only when both worktrees are clean and isolated work has been committed; conflicts automatically abort the merge. Cleanup inspects modified, untracked, ahead, and ignored worktree-only state and requires an explicit destructive confirmation when any could be lost, then removes the thread's checkpoint and applied-baseline refs. Missing app-managed worktrees can be recreated from their surviving branch after pruning stale Git registrations; the UI warns that a deleted folder's uncommitted files cannot be recovered and that a later Apply may reconcile previously copied work. Forking an isolated conversation is intentionally blocked until independent worktree cloning semantics are available.

## Sub-agent contract

Provider-native and Mythra-managed delegation are separate modes. Native
delegation uses its provider's tools and runtime ownership. The private App
Server's native multi-agent support defaults off and is enabled explicitly for
eligible native-mode turns; its limits and permissions are configured through
that runtime.

Mythra-managed V1 and V2 use the app's captured crew and local bridge. The bridge
exposes only approved destinations and applicable tools, enforces ownership and
concurrency, and keeps children in separate conversations at depth one. Parents
collect V1 results; successful V2 work additionally requires exact-result
sign-off. App-authored delegation guidance depends on the actual bridge
capabilities, rather than appearing unconditionally.

Managed parent runs can wait after a provider turn ends and continue when
results need review or a child asks a question. This follow-through is bounded,
can be stopped or opted out of, and pauses on uncertain execution or restart.
It does not implement arbitrary timers or replace provider-native lifecycle.
See [the managed conversation contract](managed-subagent-conversations.md) for
review, delivery, Stop, persistence and recovery details.

## Studio protocol map

| Surface | App Server/runtime contract |
| --- | --- |
| Files | `fuzzyFileSearch`, `fs/readDirectory`, `fs/readFile` |
| Review | `turn/diff/updated`, `gitDiffToRemote`, `review/start`; a repository-owned `git diff HEAD` fallback (staged plus working-tree diffs against the empty repository before its first commit) with a separate untracked-file listing |
| Agents | collaboration thread items, `thread/read`, `turn/interrupt` |
| Terminal | PTY `command/exec` per execution path, streamed base64 output, `command/exec/write`, `command/exec/resize`, `command/exec/terminate` |
| Checkpoints | Native temporary-index snapshots and guarded complete-worktree restore; `thread/fork`, `thread/rollback` |
| Worktrees | Native `worktree_create`/`worktree_status`/`worktree_apply_to_source`/`worktree_merge_branch`/`worktree_recreate`/`worktree_remove`; status reports changed, untracked, and ignored-file counts |
| Context | `localImage` and explicit file mention inputs on `turn/start` |
| Usage | `thread/tokenUsage/updated`, `account/rateLimits/read` |
| Tools | `skills/list`, `skills/extraRoots/set`, `mcpServerStatus/list`, project actions |
| Git | typed `git`/`gh` argv through `command/exec`, plus native `workspace_git_info`/`workspace_git_initialize`; destructive tracked-file restore requires UI confirmation |

Standalone terminal, project-action, and Git commands receive an explicit sandbox policy derived from the same Read only / Ask to act / Full access setting used by agent threads. Free-form user commands are handed to the platform shell through one shared abstraction — a `zsh` login shell on macOS, `cmd.exe` on Windows — so no surface hard-codes an interpreter that only exists on one platform.

## Filesystem checkpoint contract

For a project whose selected folder is the root of a Git repository, Mythra Code captures a hidden snapshot immediately before a model turn and closes it with a second snapshot when the turn ends. Snapshot creation uses a temporary Git index, so the user's branch, `HEAD`, staged changes, and public commit history are not modified. Tracked files and untracked non-ignored files are represented; ignored paths remain outside checkpoint management.

Restoring either side of a checkpoint:

1. refuses to run while any thread is editing the same project;
2. creates a complete current-state safety checkpoint;
3. verifies natively that the worktree still matches that safety snapshot;
4. replaces the complete non-ignored source worktree with the selected snapshot;
5. preserves later snapshots as alternate restore points and leaves Git commits, `HEAD`, the real index, and ignored files unchanged.

The UI's Accepted flag is metadata only and can always be reversed. Conversation rollback remains independent and never claims to change files.

## Remote work contract

One installation can work in the live threads of another on the same network. The full design is in [the remote LAN contract](features/remote-lan.md); these are the rules other code has to respect.

- **Roles.** The host is the computer doing the work and the viewer only renders. The role is independent of which side dialed, because Windows may block inbound connections and a host can dial out instead.
- **Off means off.** With hosting off there is no listener or announcement. Browsing starts only when hosting is on, a device is paired, or the user chooses **Find nearby devices**, so an upgrade can't trigger the macOS Local Network prompt on its own.
- **Authorization is native.** Rust authorizes each operation from the TLS-proven key and the current grant. The renderer gets the verified device and grant with each request and rechecks project scope against host data, which only it holds. A viewer never supplies a path, credential, permission increase, or execution folder.
- **The renderer stays the host.** Rust owns transport, authorization, the event log, and the journal. Thread logic stays in the renderer and is reached through a `remote-host-request` event with a generation-fenced lease. If the lease is lost, Rust refuses host work and tells viewers the host is recovering, instead of reporting a confident idle state.
- **Explicit targets.** Remote actions address a thread directly through `resolveThreadExecutionContext`. They never select a thread, change a draft, or move the host's UI.
- **Every mutation is journaled.** A viewer-generated `opId` and increasing `opSeq` are claimed before dispatch, a repeated `opId` never runs twice, and an unconfirmed outcome stays uncertain rather than being retried. The viewer allocates, saves, and sends each action in one per-device queue so a later action can't overtake an earlier one.
- **Allowlisted wire shapes.** Timeline frames, Studio reads, and approvals are projected field by field. Nothing crossing the link is a copied store object.
- **Same app, different machine.** Remote mode renders the real components through environment seams over a hidden, still-running local tree. Every stored key includes the machine, and an active-machine router sends global shortcuts, the palette, and file drops to the visible machine. A remote control never falls back to this device's settings.
- **Git stays safe to read.** Remote Git reads run against a private metadata snapshot with fsmonitor, filter, and credential configuration removed. Remote Git writes, checkpoint restores, and worktree changes also need the Terminal capability, because hooks and helpers can run commands.

## Provider contract

### OpenAI

The native host starts App Server with a Mythra Code-specific `CODEX_HOME`. The webview begins `account/login/start` with `type: "chatgpt"`, then opens the returned authorization URL. App Server owns the callback, token refresh, account state, and subscription rate-limit handling.

### OpenRouter

The native host defines a custom `openrouter` provider with:

```toml
[model_providers.openrouter]
base_url = "https://openrouter.ai/api/v1"
env_key = "OPENROUTER_API_KEY"
wire_api = "responses"
```

The key comes from the OS credential store and is added only to the App Server child environment. Saving or replacing the key restarts App Server so the child receives the new credential. At runtime the host also injects a loopback proxy as the provider `base_url`; the proxy holds the real bearer key, whitelists request headers, and sanitizes tool JSON schemas that OpenRouter destinations reject.

### Experiential Labs

`openai_custom` runs the user's own Experiential Labs API key against a base URL from Settings (`openaiCustomBaseUrl`, default `https://api.experientiallabs.ai/v1`, editable for self-hosted gateways), separate from the `openai` sign-in. The internal id dates from 1.36.0 and is kept so saved threads and models keep working. `src-tauri/src/openai_custom.rs` owns it:

- App Server gets a placeholder key and the loopback relay as `base_url`. The relay adds the real key, forwards a header allowlist, serves only the Responses and model-list paths, and reads the saved base URL for every request, so no thread or renderer value can redirect it. Without the relay, these threads are refused.
- Native writes the whole provider table on `thread/start`, `thread/resume` and `thread/fork` and discards any `model_provider*` key the request carried. That is why this provider can skip the OpenAI account check.
- Only a key starting with `xpl_` is ever sent to `experientiallabs.ai` or its subdomains, checked on every request; other hosts accept any key. The default saved by 1.36.0 (`https://api.openai.com/v1`) is read as the current default, and typing an `api.openai.com` address is refused.
- Hosted web search stays available only for `openai.com` hosts.
- It is always API-billed. Its billing generation in `provider_billing_choices` advances on a key change and when the saved base URL changes.
- Titles, preference learning and discovery call `{base}/responses` directly with the same saved key and base URL.

### LM Studio

LM Studio is a custom App Server provider using `wire_api = "responses"` and the user-configured server URL (default `http://127.0.0.1:1234/v1`). It is registered in the generated per-thread config under the private id `lmstudio_openkiwi`, never `lmstudio`: Codex reserves `lmstudio` (with `openai`, `ollama`, and `amazon-bedrock`) as a built-in provider and fails the entire config load if a `model_providers` entry shadows one. `lmstudio` remains the app-facing provider identity in settings, thread records, and the sub-agent roster; `codexModelProviderId` is the single translation point. The native host queries LM Studio's richer `/api/v1/models` catalog first so the UI can exclude embedding models and retain context-window, reasoning, and tool-use metadata; older servers fall back to the OpenAI-compatible `/v1/models` endpoint.

An optional API token is stored in the OS credential store and passed only to the local App Server child as `LMSTUDIO_API_KEY`; unauthenticated localhost servers receive LM Studio's conventional placeholder token. Connected-app tools are disabled for the provider, while Mythra Code's shell, files, permissions, MCP servers, workflows, schedules, and managed sub-agent bridge remain available. The catalog's reported context window is injected into root, resumed, forked, automated, and sub-agent threads.

### Cursor

Cursor threads use the locally installed official Cursor Agent CLI in `acp` mode. The native host initializes and authenticates the ACP connection, obtains the account's live model catalog through `cursor/list_available_models`, creates or loads a Cursor session, applies model selection through the session's advertised model config option, and streams `session/update` notifications into Mythra Code. Permission and question requests remain pending over JSON-RPC until the user answers in Mythra Code. Session IDs and mirrored transcripts are stored locally so threads resume across app restarts; Cursor retains control of subscription authentication, entitlements, usage, and limits.

### Claude

Claude threads bypass App Server entirely. The native host resolves the locally installed Claude Code CLI (`resolve_claude_binary`: PATH, well-known install dirs, login-shell fallback, `MYTHRA_CODE_CLAUDE_PATH` override) and spawns **one CLI process per turn** in `-p --input-format stream-json --output-format stream-json` mode:

- Thread identity is an app-minted UUID passed as `--session-id` on the first turn and `--resume` on later turns, so conversations persist in Claude Code's own session store and survive app restarts. Transcripts are additionally mirrored into Mythra Code's SQLite state for instant thread switching.
- Permission modes map to CLI flags: manual approvals use `--permission-prompt-tool stdio` and surface as `control_request`/`control_response` exchanges routed through the same approval UI as Codex; read-only removes editing and executing tools; full access passes `bypassPermissions`. Every mode receives an explicit `--tools` coding-tool allowlist plus named defense-in-depth denials for known native agent, workflow, peer-messaging, scheduling, and remote-trigger tools. The allowlist makes provider-native fan-out fail closed when Claude Code adds or renames a tool. Unknown control requests are answered with an error response so a newer CLI cannot stall a turn.
- `--setting-sources ""` keeps the user's personal Claude Code settings, hooks, and allowlists out of Mythra Code sessions. Subscription-only auth is enforced by scrubbing `ANTHROPIC_*`/Bedrock/Vertex credential overrides from the child environment.
- Events are emitted to the webview as `claude-event` tagged with `threadId` and `turnId`; `src/lib/claudeEvents.ts` normalizes the CLI's stream (`stream_event` deltas, `assistant`/`user` messages, `result`) into the same task-store shapes the Codex router produces. Interrupts are cooperative (a `control_request` on stdin) and escalate to a process kill if the CLI does not unwind within a grace period.
- Selected skills are bridged through a generated plugin directory passed via `--plugin-dir`. Mythra Code sub-agents use only the root thread's private `mythra_agents` MCP bridge; child threads start through the same provider path without that bridge, enforcing depth one.

## Protocol handling

The Rust host assigns numeric request IDs and stores one-shot response channels in a pending map. A stdout task parses JSONL:

- messages with `id` plus `result`/`error` resolve a pending client request;
- notifications and server-initiated requests are emitted to the webview;
- stderr is emitted only as diagnostic status text;
- connection loss fails all pending requests.

The webview handles streamed assistant deltas, completed items, command/file/sub-agent activities, live diffs, terminal bytes, token usage, account updates, turn lifecycle, command/file/permission approvals, structured agent questions, and MCP elicitation forms. Current-time requests are answered automatically. Every event is routed by thread ID.

## Deliberate constraints

- No remote App Server listener. App Server stays on stdio; the optional LAN listener belongs to the Rust host, is off by default, and speaks only the authenticated remote protocol.
- Shell execution is available only through the allowlisted App Server terminal RPC and always carries the selected sandbox policy.
- No raw HTML/Markdown execution from model content.
- No automatic import of global Codex config, auth, skills, or project instructions.
- No silent provider fallback between OpenAI and OpenRouter.

## Runtime and release posture

- Mythra Code intentionally does not bundle Codex. It detects a CLI installation or the runtime inside ChatGPT for macOS, reports its version, and warns below the tested 0.145 App Server contract.
- A closed/broken App Server fails pending calls, is respawned, reinitialized, and retries the affected RPC once.
- Web assets are code-split so xterm and Markdown parsing do not block the initial shell.
- The updater reads `latest.json` from the public GitHub Releases channel, compares semantic versions, downloads a platform bundle, verifies its mandatory updater signature, installs it, and relaunches the app.
- Local contributor builds disable updater artifacts through `tauri.local.conf.json`; publisher builds enable them in the primary config.
- Version bumps update npm, Tauri, Cargo, and both lockfiles together through `npm run version:bump`.
- Platform signing, notarization, the encrypted updater private key, and staged release assets are publisher responsibilities and are not committed to this repository.
