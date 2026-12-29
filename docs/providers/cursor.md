# Cursor quirks (CURSOR-)

Written in M3.26, when `packages/provider-cursor` landed (decisions/0010). 2.0 drives the official
Cursor Agent CLI as an ACP server (`cursor-agent acp`) over stdio, one process per session, on the
**user's own sign-in**. Mythra never signs Cursor in or out, and never uses an API key.

Sources:

- **CLI** is cursor-agent `2026.08.11-e8db854` as installed on the PC
  (`%LOCALAPPDATA%\cursor-agent\versions\2026.08.11-e8db854`), read on 2026-12-20: its ACP code
  (`911.index.js`), the ACP SDK (`8096.index.js`) and the CLI core (`index.js`).
- **1.x** entries were first written as `ACP-0xx` in [acp.md](acp.md), harvested from 1.x's Cursor
  adapter. Where one applies to this adapter it is carried over here, and its Source names the
  ACP entry. acp.md stays as the starting point for a generic ACP adapter.
- **Fixtures** are in `packages/provider-cursor/fixtures/cursor/`. `signed-out.jsonl` is a live
  recording. The CLI's saved sign-in had expired (2026-12-13), so `plain`, `approval`,
  `interrupt`, `usage-limit`, `load-replay` and `native-task` are written by hand from the CLI's own code, and
  their headers say so. Re-record them once Cursor is signed in. Subprocess-fake cases live in
  `packages/provider-cursor/src/testing/`.

Nothing below has run against a live signed-in turn yet, so "Last known versions" says where each
entry comes from.

Code that handles one of these cites it as `// quirk: CURSOR-NNN`.

Citations: enforced (since M3.26 landed `packages/provider-cursor`).

ACP entries that don't apply: ACP-010 (Mythra starts the turn on Cursor's first output, since
ACP has no start reply), ACP-011 (Cursor cancels the running prompt instead, CURSOR-006), ACP-012
(this build sends no usage over ACP, CURSOR-009), ACP-015 (the engine opens a new session whenever the
binding changes), ACP-018 (no WSL support), ACP-019 (engine-level Stop).

## What each access level allows

Cursor asks before shell commands outside its allowlist, MCP tools, web fetch and search, and
writes outside the workspace (except the temp folder and a few special paths). It never asks
before editing inside the workspace, so there is no "Ask first" level (CURSOR-007). No level has an
OS sandbox: Mythra pins Cursor's own sandbox off (CURSOR-016), so every level reports
`enforcement` truthfully as `approvalOnly` or `none`.

- **Read-only** (`approvalOnly`): Cursor's Ask mode, and Mythra denies every request with
  `reject-once`. Ask mode is a tool choice the backend makes; nothing local blocks an edit.
- **Auto-edit** (`approvalOnly`): Cursor's Agent mode. Edits inside the folder run without asking;
  every request goes to the user.
- **Full access** (`none`): Agent mode, and Mythra allows every request with `allow-once`.

Mythra's own MCP tools are allowed in every level (CURSOR-021), like Claude's.

## Settings, folders and sign-in

Each process gets `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` in Mythra's own Cursor folder,
`~/.mythra/code-cursor` beside the state folder (`config/`, `data/`, and an empty `catalog/` for
the model list). Before each start, Mythra copies the user's `cli-config.json` into it, with
`approvalMode` and the sandbox pinned (CURSOR-002, CURSOR-016). Session stores
(`config/acp-sessions/<id>`) live there too, so Mythra's sessions never mix with the user's own,
and a one-off session's store is deleted when it closes. The plan's usage is read in a folder of its own there,
`usage/`, which is deleted after each read (CURSOR-034). The user's `~/.cursor` is read and never
written. Their saved sign-in is only checked for an API key (CURSOR-004), and nothing from it is kept or
shown. It's in `%APPDATA%\Cursor\auth.json` on Windows and in `~/.config/cursor/auth.json` on Linux. On macOS
it's in the login keychain: account `cursor-user`, services `cursor-access-token`, `cursor-refresh-token` and
`cursor-api-key`. The CLI reads and writes those with `/usr/bin/security`. Only with
`AGENT_CLI_CREDENTIAL_STORE=file` does it use `~/.cursor/auth.json` there, and Mythra doesn't pass that on.

---

### CURSOR-001 — Windows launchers sit over a private Node
- Status: active
- Seen in: CLI; 1.x (ACP-004)
- Symptom: The installer puts `cursor-agent.cmd`, `agent.cmd` and PowerShell launchers in
  `%LOCALAPPDATA%\cursor-agent`. They pick the newest `versions\<YYYY.MM.DD[-HH-MM-SS]-commit>\` build
  and run its own `node.exe index.js`. Starting a `.cmd` goes through `cmd.exe`, which brings
  quoting trouble and a console window. A build that is still downloading can be the newest folder.
- Handling: Launch `<build>\node.exe <build>\index.js acp` directly, using the newest build that has
  both files. Builds order by date, then build time. On macOS the root is `~/.local/share/cursor-agent`, with
  the same layout (seen with 2026.07.23-e383d2b). **A newer Mac build may not have it:** an unfinished download
  of 2026.09.10-fd3934a there has one program, `cursor-agent-sea`, and no `node` or `index.js`. Mythra wouldn't
  find such a build. Not checked with a finished one.
- Proof: `install.test.ts`.
- Last known versions: cursor-agent 2026.08.11-e8db854 (launcher scripts read, handshake run)
- Removal condition: Cursor ships a native executable.
- Source: `cursor-agent.ps1`; harvested as ACP-004

### CURSOR-002 — Model and reasoning choices are written into Cursor's config folder
- Status: active
- Seen in: CLI
- Symptom: `session/set_config_option` for the model or a reasoning level saves it through the
  CLI's config provider into `cli-config.json` and `acp-config.json` in the config folder
  (`CURSOR_CONFIG_DIR`, else `~/.cursor`). The model is process-wide
  (`syncSessionsToCurrentModel`). With the user's folder, every Mythra pick would change the
  user's own Cursor default.
- Handling: Each process gets Mythra's own `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR`, holding a fresh
  copy of the user's `cli-config.json` written atomically before each start (or removed when
  there is none). The model, then the reasoning level if the model offers the one asked for, is
  set on every session. The catalog marks the user's own model as the default.
- Proof: `session.test.ts` ("lists models … applies the pick to a copy", "runs in the session's
  folder …"); `home.test.ts`.
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Cursor keeps session settings per session.
- Source: `911.index.js` `applyParameterizedModelConfigOption`, `setCurrentModelWithParameters`

### CURSOR-003 — Sign-in is decided once at start, and an expiring token counts as signed out
- Status: active
- Seen in: CLI (recorded); 1.x (ACP-003, ACP-013)
- Symptom: The ACP server checks the saved sign-in when it starts. A token that expires within
  five minutes counts as signed out and isn't refreshed. Then `session/new`, `session/load`,
  `session/list` and `cursor/list_available_models` answer `-32000 Authentication required`. Calling
  `authenticate(cursor_login)` opens a browser. `agent status` can still say "authenticated" from
  cached credentials.
- Handling: Never call `authenticate`. Detection reads the model catalog in Mythra's empty folder,
  and "Authentication required" reports `signedOut` and the user signs in from Mythra (CURSOR-033).
  Opening a session then fails as `signedOut`.
- Proof: `fixtures/cursor/signed-out.jsonl` (recorded 2026-12-21, saved sign-in expired);
  `session.test.ts` ("reports a signed-out Cursor and never signs in").
- Last known versions: cursor-agent 2026.08.11-e8db854 (recorded)
- Removal condition: Never.
- Source: `911.index.js` `ensureSharedServices`, `authenticate`; harvested as ACP-003 and ACP-013

### CURSOR-004 — A saved API key makes ACP start-up delete the user's saved sign-in
- Status: active
- Seen in: CLI (code only; not run, because running it would delete the sign-in)
- Symptom: When the saved sign-in (`auth.json`, or the login keychain on macOS) holds an API key, the ACP
  server's start-up check in login mode calls `clearAuthentication()`, which removes the user's whole saved
  sign-in. `CURSOR_API_KEY` or `--api-key` would also switch the CLI to API-key billing.
- Handling: Before any Cursor process starts, check `auth.json` for a non-empty `apiKey`, looking at nothing
  else. On macOS also ask the login keychain whether it has an entry `cursor-api-key`: its description only,
  never the key, so macOS shows no dialog. If there is one, detection reports `billingAmbiguous` and opening
  fails without starting Cursor. The child environment drops every `CURSOR_*` variable, and `--api-key` is
  never passed.
- Proof: `session.test.ts` ("never starts Cursor while its saved sign-in holds an API key", "runs
  in the session's folder … no key from the environment", "asks a Mac's keychain for an API key too");
  `home.test.ts`.
- Last known versions: cursor-agent 2026.08.11-e8db854 (code); 2026.07.23-e383d2b on macOS (code)
- Removal condition: Cursor stops clearing the sign-in at ACP start-up.
- Source: `index.js` start-up auth check (`clearAuthentication` in login mode)

### CURSOR-005 — Turn errors arrive as assistant text, and the prompt still ends `end_turn`
- Status: active
- Seen in: CLI
- Symptom: A failure inside a prompt is sent as a last `agent_message_chunk`. Examples are
  "\n\nPlease sign in to continue", "\n\nUpgrade your plan to continue" (usage, rate limits,
  plan-only models), "\n\nAdd a payment method to continue", "\n\nCheck your settings to continue",
  "\n\nError: [unauthenticated] …" and "\n\nError: RetriableError: …". Then `session/prompt` answers
  `end_turn`.
- Handling: Hold an assistant chunk that matches one of those forms. If more content follows, show
  it as text after all. If the prompt then ends, fail the turn: sign-in → `auth`; plan or payment →
  `usageLimit`; anything else → `unknown`. The text becomes the error message.
- Proof: `fixtures/cursor/usage-limit.jsonl` (hand-written); `parser.test.ts` ("turn errors arrive
  as assistant text").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Cursor reports turn errors as a prompt error or a stop reason.
- Source: `911.index.js` `processPrompt` error handling

### CURSOR-006 — A second `session/prompt` cancels the running one
- Status: active
- Seen in: CLI; 1.x (ACP-011 steered with a second prompt)
- Symptom: `handlePrompt` cancels the pending prompt before it starts the new one. A second prompt
  sent as a steer ends the running turn.
- Handling: Steer is unsupported. A busy session refuses `send`, and the engine queues the message
  for the next turn.
- Proof: the contract suite's "result during a turn" (busy refusal) with the fake.
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: ACP adds steering, or Cursor queues prompts.
- Source: `911.index.js` `handlePrompt` (`pendingPromptCancel`); see ACP-011

### CURSOR-007 — Edits inside the workspace never ask, and Ask mode is only the backend's choice
- Status: active
- Seen in: CLI; 1.x (ACP-001)
- Symptom: Writes inside the workspace are allowed without a permission request, so denying
  requests doesn't make a session read-only. Ask mode ("Q&A mode - no edits or command execution")
  only tells the backend which tools to offer; nothing local blocks a write. A loaded session keeps
  its stored mode.
- Handling: Read-only sets ACP mode `ask` and denies every request itself. Other levels set `agent`.
  The mode is set on every session, new or loaded, and opening fails if Cursor refuses it. There
  is no "Ask first" level, and each mode reports `enforcement: approvalOnly`.
- Proof: `session.test.ts` ("Read-only runs Cursor's Ask mode and denies requests without asking").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Cursor enforces Ask mode locally, or asks before workspace edits.
- Source: `911.index.js` `buildModesStateFromCliMode`, `requestApproval`; harvested as ACP-001

### CURSOR-008 — "Allow always" writes Cursor's allowlist
- Status: active
- Seen in: CLI; 1.x (ACP-002)
- Symptom: Choosing `allow-always` saves `Shell(cmd)`, `Write(path)` or `Mcp(server:tool)` into the
  config folder's allowlist, where it outlives the session.
- Handling: Answers a mode gives by itself use `allow-once` or `reject-once` only. Without a
  one-off deny, Read-only cancels the request, which Cursor treats as a refusal. "Allow always"
  is offered as "Allow for this session"; the button says "Allow for this thread", as for every
  provider. It lands in Mythra's settings copy, which the next Cursor start replaces (CURSOR-032). Other Mythra
  Cursor sessions running at the same time may also see it until they restart.
- Proof: `parser.test.ts` (option labels); `session.test.ts` (Full access answers `allow-once`);
  `home.test.ts` (the copy is replaced).
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Never.
- Source: `911.index.js` `persistAllowlistEntry`; harvested as ACP-002

### CURSOR-009 — No usage is reported over ACP
- Status: active
- Seen in: CLI
- Symptom: This build sends no `usage_update` and no usage in the prompt's reply, so a turn has no
  token counts. ACP-012's cumulative snapshots never arrive.
- Handling: No `usage` events. The contract harness sets `reportsUsage: false`, and Cursor
  turns don't count toward Mythra's token totals. How much of the plan is used comes from another place
  (CURSOR-034); it is a share, without tokens or cost, and says nothing about one turn.
- Proof: the contract suite with the fake; `fixtures/cursor/plain.jsonl` (hand-written) has none.
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Cursor reports usage. Then handle it as ACP-012 says.
- Source: `911.index.js` (no `usage_update` anywhere)

### CURSOR-010 — `session/load` replays the session's history first
- Status: active
- Seen in: CLI; 1.x (ACP-007)
- Symptom: Before it answers, `session/load` re-sends the history as updates (`user_message_chunk`,
  `agent_message_chunk`, `agent_thought_chunk`, and tool calls with `replay-…` ids). Shown live,
  these would duplicate the thread.
- Handling: Drop every update while `session/load` is pending. Mythra draws history from its own
  store.
- Proof: `fixtures/cursor/load-replay.jsonl` (hand-written); `parser.test.ts` ("drops the history
  session/load replays").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Never (ACP behaviour).
- Source: `911.index.js` `loadSession`; harvested as ACP-007

### CURSOR-011 — No message boundaries
- Status: active
- Seen in: CLI; 1.x (ACP-009)
- Symptom: Text streams as chunks with no "message done". Cursor writes before and after tools.
- Handling: A new segment starts when the channel changes (thinking or reply) or after a new tool
  call. Updates to a known tool don't start one.
- Proof: `parser.test.ts` ("starts a new message after a tool or a change of channel").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: ACP adds message boundaries.
- Source: harvested as ACP-009

### CURSOR-012 — Questions come through Cursor's own `cursor/ask_question` request
- Status: active
- Seen in: CLI
- Symptom: The ask-question tool sends `cursor/ask_question {toolCallId, title, questions: [{id,
  prompt, options: [{id, label}], allowMultiple}]}` and expects `{outcome: answered | skipped |
  cancelled}`. If the client says "method not found", Cursor asks each question as a permission
  request instead. Its options are then `allow_once` choices plus `__ask_question_skip__`, which
  a mode's automatic "allow once" would answer for the user.
- Handling: Answer `cursor/ask_question` directly. The user picks among the offered options only
  (`allowText: false`). No choice sends `skipped`, with any typed text as the reason. The tool takes
  no typed answer, and whether a model gets it is decided on Cursor's servers, so a Cursor agent is
  also given Mythra's own `mythra_ask` (the `mythraAsk` capability) and told to ask with it.
- Proof: the contract suite's question scenario with the fake (hand-written frames).
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: ACP standardises questions.
- Source: `911.index.js` `ask-question-handler.ts`

### CURSOR-013 — The process's own folder decides rules, skills and sub-agents
- Status: active
- Seen in: CLI; 1.x (ACP-016, catalog folder)
- Symptom: Shared services use `process.cwd()` for rules, skills, sub-agents and file tracking. The
  session's `cwd` only sets the permission workspace. The catalog call loads the folder it runs in.
- Handling: One process per session, started in the session's folder. The catalog and detection
  run in an empty folder of Mythra's.
- Proof: `session.test.ts` ("runs in the session's folder …").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Cursor scopes those to the session's `cwd`.
- Source: `911.index.js` shared services; harvested from ACP-016

### CURSOR-014 — Closing stdin doesn't end the process
- Status: active
- Seen in: CLI (the handshake probe had to be killed)
- Symptom: After stdin closes, `cursor-agent acp` keeps running. A killed process also leaves its
  in-use marker, an empty `versions/<build>/.running/<pid>` file, in the install folder.
- Handling: Closing a session ends stdin, waits 500 ms, then kills the child Mythra started, never
  by name or PID. The markers are left alone: Cursor deletes those of dead processes itself when it
  checks whether a build is in use (`install-in-use-marker.ts` in `index.js`).
- Proof: `session.test.ts` ("ends a Cursor that keeps running after its input closes"), with a fake
  that does the same.
- Last known versions: cursor-agent 2026.08.11-e8db854 (run)
- Removal condition: Cursor exits on EOF.
- Source: handshake probe, 2026-12-20; `index.js` (`install-in-use-marker.ts`)

### CURSOR-015 — `session/prompt` lasts the whole turn; handshakes need deadlines
- Status: active
- Seen in: 1.x (ACP-005)
- Symptom: A blanket timeout kills long turns, and no timeout lets a wedged agent hang. Starting a
  session cold-starts its MCP servers.
- Handling: The prompt has no deadline; Stop or closing the session ends it. `session/new` and
  `session/load` get 180 s, and everything else 45 s.
- Proof: none automated; a 45 s wait is too slow for the suite. See `connection.ts` `deadlineMs`.
- Last known versions: 1.x evidence, 2026-11
- Removal condition: Never.
- Source: harvested as ACP-005

### CURSOR-016 — The user's approval mode and sandbox would change what a level allows
- Status: active
- Seen in: CLI
- Symptom: `cli-config.json` can set `approvalMode` to `unrestricted` (no requests at all) or
  `auto-review`, and can turn on Cursor's sandbox. Either would make Mythra's levels mean something
  else for this user.
- Handling: The settings copy pins `approvalMode: "allowlist"` and `sandbox.mode: "disabled"` and keeps
  the rest of the user's settings (their allowlist included).
- Proof: `session.test.ts` ("… applies the pick to a copy" checks the copy).
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Never.
- Source: `index.js` config schema (`approvalMode`, `sandbox`)

### CURSOR-017 — "Run Everything" persists in the session store
- Status: active
- Seen in: CLI
- Symptom: `--force` sets `isRunEverything` in the session's stored metadata. Later loads keep it and
  auto-approve web fetch and search, whatever the level. Nothing resets it.
- Handling: Never pass `--force`. Full access answers each request itself with `allow-once`.
- Proof: `session.test.ts` ("Full access allows each request once by itself and never saves it").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Never.
- Source: `911.index.js` session metadata (`isRunEverything`)

### CURSOR-018 — No system channel, but an MCP server's `instructions` reach the model
- Status: active
- Seen in: CLI; 1.x (ACP-014)
- Symptom: ACP has no system prompt. Text in a user message stays in history and can be lost to
  summarisation. Cursor reads AGENTS.md, CLAUDE.md and `.cursor/rules` from its folder itself.
  It also reads the `instructions` each MCP server answers `initialize` with, those given in
  `session/new` and `session/load` included, and sends them with every request
  (`mcp_instructions` in the request context). How its backend words them for the model isn't known.
- Handling: `instructions.injection: "mcpServer"`. The adapter adds the header
  `x-mythra-instructions` to Mythra's server, and `/mcp` then answers `initialize` with the blocks
  the other providers get in the prompt: Mythra's tools (`mythra_delegate` as the only way to start a
  sub-agent) and the user's sub-agent guidance. Without the header there are none, so nobody gets
  them twice. Relay's injected files and a handoff's briefing still don't reach Cursor.
- Proof: `session.test.ts` (the header, "runs in the session's folder …");
  `apps/engine/src/mcp/mcp.test.ts` ("enforces depth and fan-out limits …" compares both texts).
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: ACP adds a system channel.
- Source: `911.index.js` (session MCP servers), `index.js` `McpManager.getInstructions`; harvested as
  ACP-014

### CURSOR-019 — Declare no client file system or terminal; refuse unknown requests
- Status: active
- Seen in: CLI (recorded handshake); 1.x (ACP-017)
- Symptom: With `fs` or `terminal` declared, file and command work would route through Mythra,
  which would then have to enforce permissions itself. Plan mode also sends
  `cursor/create_plan`, which Mythra doesn't handle.
- Handling: `initialize` declares `fs: {readTextFile: false, writeTextFile: false}, terminal: false`.
  Any other agent request gets a JSON-RPC error (-32601), never an empty result, which could read
  as consent. Inside a turn the user sees `request.unsupported`.
- Proof: `fixtures/cursor/signed-out.jsonl` (the recorded `initialize`); `parser.test.ts` ("refuses
  an unknown agent request inside a turn").
- Last known versions: cursor-agent 2026.08.11-e8db854 (recorded)
- Removal condition: Mythra implements client fs and terminal.
- Source: harvested as ACP-017

### CURSOR-020 — Updates can arrive after the prompt's reply
- Status: active
- Seen in: 1.x (ACP-008)
- Symptom: A `session/update` after the reply would reopen a finished turn or put a tool below the
  final answer.
- Handling: The reply ends the turn. Later updates are dropped, and requests outside a turn are
  refused.
- Proof: `parser.test.ts` ("drops updates after the prompt's reply …").
- Last known versions: 1.x evidence, 2026-11
- Removal condition: Never.
- Source: harvested as ACP-008

### CURSOR-021 — Mythra's own MCP tools ask like any other MCP tool
- Status: unverified
- Seen in: CLI (code)
- Symptom: Cursor asks before every MCP call not in its allowlist, Mythra's own (delegation,
  plans) included. The request's title is `"<name>: <tool>"`, and whether `<name>` is the server name
  Mythra gave wasn't confirmed live.
- Handling: A request for a tool call Cursor announced with `rawInput.providerIdentifier` naming
  Mythra's server, or titled `"<Mythra's server>: …"`, is allowed with `allow-once` in every level.
- Proof: `session.test.ts` ("allows Mythra's own MCP tools, asks for others, …"), with the fake.
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Confirmed live (then active), or Cursor stops asking for client-provided servers.
- Source: `911.index.js` `formatOperation` (MCP case)

### CURSOR-022 — A failed tool still reports `completed`
- Status: active
- Seen in: CLI
- Symptom: `tool_call_update` ends with `status: "completed"` even when the tool failed. The failure
  is only in `rawOutput`: `error`, or a shell's non-zero `exitCode`.
- Handling: A finished call with `rawOutput.error` or a non-zero exit code is `failed`.
- Proof: `parser.test.ts` ("reads a failed tool from its output …").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Cursor reports `failed`.
- Source: `911.index.js` `toolCallCompleted`, `extractToolCallOutput`

### CURSOR-023 — A write Cursor doesn't take leaves the stream unusable
- Status: active
- Seen in: 1.x (ACP-006)
- Symptom: A write that misses its deadline means Cursor stopped reading, and what happened to the
  line is unknown. Waiting on it hangs the turn.
- Handling: On a write timeout, fail every waiting request with that cause, kill the process, and
  let its exit end the turn (`failed`, `crash`, naming the cause). The next send opens a new process.
- Proof: `process.test.ts`.
- Last known versions: 1.x evidence, 2026-11
- Removal condition: Never.
- Source: harvested as ACP-006

### CURSOR-024 — Cursor keeps no usage record on this computer
- Status: active
- Seen in: this PC's Cursor data (2026-12-21): the agent CLI's chat stores hold messages without
  token counts, and the editor's state database holds only scattered `tokenCount` values with no
  model or time.
- Symptom: Nothing on disk says what Cursor's requests used, and its turns in Mythra report no
  usage either (CURSOR-009).
- Handling: The usage history reads nothing of Cursor's. Its source says "doesn't keep a usage
  record on this computer" instead of showing zero, unless Mythra recorded turns of it with tokens.
  That is about requests, tokens and cost; the plan's limits are shown, read from Cursor's screen (CURSOR-034).
- Proof: `apps/engine/src/features/usage-history.test.ts`: Cursor's source is `none` with no
  requests.
- Last known versions: Cursor agent CLI, December 2026
- Removal condition: Cursor writes usage locally or reports it in ACP; then read it.
- Source: `apps/engine/src/features/usage-history.ts` (`#sources`)

### CURSOR-025 — Cursor's own sub-agents can't be turned off in ACP
- Status: active
- Seen in: CLI (code)
- Symptom: Cursor's agent has a Task tool that starts sub-agents (`explore`, `shell`, `browser_use`, the
  user's own from `.cursor/agents` and others). They run inside Cursor: no thread, nothing to open,
  steer or stop. Which tools the model gets is the backend's choice, and none of the CLI's ways to
  change it is open to Mythra:
  - `--exclude-tools` and `--allowed-tools` exist but are hidden ("internal only"). They only add a
    request header (`x-cursor-agent-exclude-tools`) in the terminal and `--print` modes.
    `cursor-agent acp` accepts them and does nothing with them.
  - Permission rules have no entry for Task, and starting one sends no permission request.
  - A `subagentStart` hook can deny one, but hooks load only from the user's `~/.cursor`, the project,
    the computer's managed folder and the team's dashboard, not from `CURSOR_CONFIG_DIR`. Mythra
    writes none of those. Users also report denials that weren't enforced (forum, 2026-07).
- Handling: `mythra_delegate` is described as the only way to start a sub-agent, as with the others
  (CURSOR-018). One Cursor starts anyway has a `subagent` row named after its task, which the UI marks
  as run by Cursor itself, in the conversation and the Agents panel, as for CLAUDE-082.
  `nativeSubagents` stays true.
- Proof: `fixtures/cursor/native-task.jsonl` (hand-written); `parser.test.ts` ("gives each one row, from
  its start to its end, and no refusals").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: `cursor-agent acp` gets a way to leave tools out. Then turn Task off, as for
  CLAUDE-081.
- Source: `index.js` (options), `6201.index.js` `exclude-tools-headers.ts`, `911.index.js` `acp/run.ts` and
  `session-resources.ts`, `190.index.js` (hook paths);
  https://forum.cursor.com/t/subagentstart-hook-deny-is-not-enforced/166143

### CURSOR-026 — A sub-agent's call can end before the agent does, and is followed by a request
- Status: active
- Seen in: CLI (code)
- Symptom: A Task call is an ordinary `tool_call` with `rawInput._toolName: "task"`. It can be
  announced before its description has streamed ("Task: Subagent task"), and no later update names
  it. A background agent's call is `completed` at once with `rawOutput.isBackground: true`; ACP
  never says when the agent ends. What an agent does inside isn't sent. After the call, Cursor
  sends `cursor/task` (also `cursor/update_todos` and `cursor/generate_image` after theirs), which it
  calls a notification but sends as a request. Refused, each one showed in the thread as "Denied a
  request Mythra doesn't support".
- Handling: One row per call. One without a name is "Cursor sub-agent". A background agent's row stays
  open until the turn ends: done after a completed turn, else stopped. The agent may work on after
  that in Cursor's process, unseen, until the session closes. The three requests get an empty result
  and show nothing.
- Proof: `fixtures/cursor/native-task.jsonl` (hand-written); `parser.test.ts` ("sub-agents Cursor starts
  itself"); `session.test.ts` ("answers what Cursor only tells it with an empty result …").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: ACP reports an agent's end and Cursor sends these as notifications.
- Source: `911.index.js` (`sendUpdate`, `extractToolCallOutput`, `sendToolExtensionNotification`),
  `201.index.js` `cli-subagent-host-adapter.ts`

### CURSOR-027 — Cursor gives up on an MCP call after a minute
- Status: active
- Seen in: CLI (code)
- Symptom: Cursor calls a tool with the MCP SDK's default time limit of 60 seconds, and progress messages
  don't extend it. A tool that waits for the user would fail while they think.
- Handling: `mythra_ask` answers `waiting` with the request's id after 45 seconds, while the card stays open; the
  agent calls again with that id. An answer given in between isn't lost: the next call returns it.
- Proof: `apps/engine/src/mcp/ask.test.ts` ("keeps the question open between calls").
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Cursor waits for a tool as long as it takes, or lets a server say how long.
- Source: `index.js` (`callTool` without a `timeout`)

### CURSOR-028 — A prompt can end without the answer being finished
- Status: active
- Seen in: ACP (specification); not seen live
- Symptom: `session/prompt` answers `refusal`, `max_tokens` or `max_turn_requests` as its `stopReason` when the answer was
  cut short. Read as "completed", half an answer looked finished.
- Handling: These three fail the turn with a sentence that says why; what was written stays.
- Proof: `packages/provider-cursor/src/parser.test.ts` ("an answer cut short by …", hand-written frames).
- Last known versions: cursor-agent 2026.08.11-e8db854
- Removal condition: Never while ACP has these stop reasons.
- Source: Agent Client Protocol, "Stop Reasons"; `packages/provider-cursor/src/parser.ts`

### CURSOR-029 — Cursor never says when background work ends
- Status: active
- Seen in: CLI (code)
- Symptom: A call that goes on in the background is `completed` at once with `rawOutput.isBackground: true`, and ACP
  has no later word on it (CURSOR-026). Whether an idle Cursor still works on something can't be known.
- Handling: Once a call went to the background, that process is never closed for being idle. It ends as any other
  does: with the engine, the thread, or a setting that needs a new session.
- Proof: `packages/provider-cursor/src/parser.test.ts` ("counts one in the background as at work …"), from
  `fixtures/cursor/native-task.jsonl` (hand-written).
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: ACP reports the end of background work.
- Source: `packages/provider-cursor/src/native-agents.ts`

### CURSOR-032 — A resumed session has lost what was allowed "for this session"
- Status: active
- Seen in: CLI (code); not seen live
- Symptom: "Allow always" is a rule in the settings copy, and the next process starts from a fresh copy (CURSOR-008).
  After a `session/load` in a new process Cursor asks again.
- Handling: The session keeps a key for each request allowed (a hash of its folder, kind, title, text and paths; the
  engine saves them with the thread), and a resumed one gets them back. The same request gets the same "Allow
  always" once; then Cursor has its rule again, and if it still asks, the user is asked. The rules themselves aren't
  written into the copy: other Mythra sessions share it. So this covers less than before the resume: Cursor's rule can
  be wider than the request (a command with other arguments), and applies again only once that very request came
  back. A request that names no command, path or MCP tool (web access) is always asked again.
- Proof: `packages/provider-cursor/src/session.test.ts` ("what was allowed for the session still is after a resume, and
  nothing more"), hand-written frames.
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Cursor takes a session's rules in `session/load`, or keeps them with the session.
- Source: `packages/provider-cursor/src/permissions.ts` (`requestGrant`), `session.ts` (`#allowed`)

### CURSOR-033 — Signing in has to run on the user's own Cursor folders, without an API key
- Status: active
- Seen in: cursor-agent 2026.08.11-e8db854 (code); not run
- Symptom: `cursor-agent login` opens the browser and saves the sign-in where every Cursor of this user looks, and who
  signed in into `cli-config.json`. In Mythra's settings copy (CURSOR-008) that second part would be lost, and with
  `CURSOR_API_KEY` in the environment Cursor would use the key instead.
- Handling: Mythra runs `cursor-agent login` in a pty with the user's own folders (`CURSOR_CONFIG_DIR` only when the
  user set it) and no key. When Cursor says it couldn't open a browser, the pty with the link opens by itself. It
  saves only once the sign-in succeeded, so cancelling keeps the old one. Never `authenticate` over ACP (CURSOR-003).
- Proof: none by a run: read in the program's code. The dialog and the engine's side are the same as for the others
  (`apps/engine/src/features/account-signin.test.ts`).
- Last known versions: cursor-agent 2026.08.11-e8db854 (code)
- Removal condition: Never.
- Source: `packages/provider-cursor/src/sign-in.ts`

### CURSOR-034 — How much of the plan is used stands only on the CLI's own screen
- Status: active
- Seen in: cursor-agent 2026.08.11-e8db854, live on Windows 11, 2026-12-29
- Symptom: For individuals, Cursor gives the plan's usage in no API, in no command that prints it, and nowhere in ACP:
  only on the screen of the interactive CLI, after `/usage`. The screen names the reset day without a year or an
  hour, shows 0% for a part its server left out, and rounds anything above 0% up to 1%. And the interactive CLI does more
  than `acp`: it asks about trusting the folder, about MCP servers and about how commands run; it updates itself
  in the background; it starts the MCP servers and hooks from the user's home folder, and fetches the account's
  plugins with Git and starts theirs. On its signed-out screen **any key starts a login in the browser**.
- Handling: Mythra opens the CLI in a hidden terminal, waits for the prompt, types `/usage`, presses Enter only once the
  menu says that is the command (else it could go to a model as a prompt), reads the panel once its last line stands
  there, and ends the program. 30 s for all of it, though it takes 2 to 3. The saved sign-in is only Cursor's to
  read (decisions/0025), and one with an API key is never started (CURSOR-004).
  - It runs in `usage/` in Mythra's Cursor folder: its own settings, data and empty working folder, so no chat gets into
    the user's history. All of it is deleted after the read.
  - It gets an empty home folder and a `PATH` with only `System32`, so no MCP server, hook or plugin starts.
  - **Windows only**, because no read elsewhere has shown figures yet. On macOS an empty home hides the login keychain,
    and with it the sign-in. A link in it to the user's `Library/Keychains` is enough: tried on macOS 27.0 with
    2026.07.23-e383d2b in the user's own session, 2026-12-29, the CLI got its token every time, with no dialog, and wrote
    nothing. But that Mac's sign-in had run out, so it stopped at the sign-in screen, and the screens after it
    are only known to be the same from its code. Left to do: a read with a valid sign-in, seeing what the CLI starts
    then; and a keychain that locks itself (that Mac's does after two hours), for which macOS may ask for the password.
    On Linux the sign-in is a file in the home folder; nobody has tried.
  - `--trust` and `showSandboxIntro: false` answer two of its questions beforehand, `--disable-auto-update` (not in its help)
    stops the update, and `NO_OPEN_BROWSER=1` keeps a browser shut.
  - Any other question, the signed-out screen, an unknown share, a failed load or the time limit ends the read with no
    value: nothing is typed, and the last known values stay with their age. A plan without included usage (a team
    billed by spending) shows none.
  - The reset time is the end of the next day with that name. The two parts are left out when both say 0% and the
    total doesn't. On-demand spending isn't shown.
  - At most one read in five minutes per sign-in, across restarts too (`minReadMs`).
- Proof: `packages/provider-cursor/fixtures/cursor/usage-screen.json` (live recording, scrubbed, its numbers changed),
  played through the real terminal code and adapter in `apps/engine/src/features/cursor-usage.test.ts`;
  `packages/provider-cursor/src/usage-screen.test.ts` for the other answers, whose texts are from the CLI's code.
- Last known versions: cursor-agent 2026.08.11-e8db854 (live). It already says on screen that the CLI is becoming "Grok Build"
  with its next update, which may change all of this; then Cursor's usage just stays away.
- Removal condition: Cursor gives individuals their usage in a command that prints it, in ACP or in an API.
- Source: `packages/provider-cursor/src/usage.ts`, `usage-screen.ts`; `packages/exec/src/hidden-terminal.ts`
