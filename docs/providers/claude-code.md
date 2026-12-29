# Claude Code quirks

The registry of everything known about driving Claude Code, harvested from Mythra Code 1.x and from
T3 Code's Agent SDK adapter before any 2.0 provider code exists (PLAN.md §2 "Provider layer", M0.6).
Code that handles a quirk cites it as `// quirk: CLAUDE-NNN`.

Citations: enforced

**Status**

- `active`: still applies when 2.0 drives Claude through the official Agent SDK (TypeScript).
- `obsolete-with-sdk`: the SDK does this for us; keep the entry so nobody re-implements it, and
  delete it once the M0.10 spike confirms.
- `unverified`: seen in one codebase or inferred, not yet confirmed against the SDK. The M0.10 spike or
  the first M3 fixture settles it.
- `deferred`: real, but handled by the later plan item named in the entry, so no code cites it yet.

**Sources**

- `1x:` is the Mythra Code 1.x clone at release 1.37.3 (commit `a50aedc`, 2026-12-18). It is a shallow
  clone, so that one commit is the only history available. Line numbers are from that commit.
- `T3:` is `pingdotgg/t3code` at `f04f0d90` (2026-12-19), which pins `@anthropic-ai/claude-agent-sdk`
  `^0.3.321`. Paths are under `apps/server/src/` unless they start with `docs/`.
- "CLI" means the Claude Code executable. Version numbers are Claude Code versions unless marked SDK.

Entries are ordered by how much damage getting them wrong would do: billing and data loss first,
then turn boundaries, then platform, then cosmetics.

## What each Access level allows

Claude Code has no OS sandbox on native Windows, and Mythra doesn't turn on the one it has elsewhere
(it passes no `sandbox` option). Each level is held only by Claude Code's permission check and
Mythra's answers to it. So the adapter reports `approvalOnly` for the first three modes and `none`
for Full access, and the composer's Access picker words its note from that.

- **Read only** (SDK mode `default`): reads and searches run, and Mythra denies every permission
  request except the model's questions (CLAUDE-034).
- **Ask first** (`default`): Claude Code asks before edits, before commands it doesn't treat as
  read-only and before each use of one of the user's own MCP tools, and Mythra shows each request.
- **Edit files** (`acceptEdits`): file edits inside the folder go ahead without asking, and so do
  simple file commands there (`mkdir`, `touch`, `cp`, `rm`, `rmdir`, `sed -i`). Other commands,
  MCP tools, and edits outside the folder or in protected paths (`.git`, `.claude`, `.vscode`, shell
  profiles) still ask (CLAUDE-077's record).
- **Full access** (`bypassPermissions`): nothing asks (CLAUDE-033).

What an MCP tool says about itself changes nothing: unlike Codex (CODEX-071), Claude Code also asks about
one that calls itself harmless. An offline probe with 2.1.346 (2026-12-22, set up like CLAUDE-077's
record) called tools with five labels (none, `readOnlyHint`, `destructiveHint: false` with
`openWorldHint: false`, all of those, `destructiveHint`) on a server of the user's, one of the
project's `.mcp.json` and one added through the SDK. All 15 calls reached the permission callback in
Ask first and in Edit files, and none in Full access. Mythra's own tools don't ask at any level
(`autoDecision`), and the claude.ai connectors are off (CLAUDE-006). Reading a resource that a server
offers (`ReadMcpResourceTool`) isn't a use of one of its tools, and runs unasked.

On an API key, Claude Code starts in its default mode, so Mythra asks for Edit files and Full access
again once the session starts, and they behave exactly as above (CLAUDE-077).

At any level, a command the user allows runs with the user's full access: it can read and change
anything their account can, inside or outside the project. Rules in the user's own Claude Code
settings count too, because Mythra loads those settings unless the thread is Isolated (CLAUDE-003).
A tool they allow runs without a request in every mode, Read only included, and Mythra never sees
it. Only a second opinion (M4.7) closes that: its session has no tool but Read, Glob and Grep
(CLAUDE-035). A `sandbox` block in the user's settings could add Claude Code's own sandbox on macOS
or Linux; Mythra doesn't set or read it, so it never claims one.

---

## Billing and auth

### CLAUDE-001 — Ambient credentials silently override the subscription
- Status: active
- Seen in: 1.x 1.37.3 (a50aedc)
- Symptom: If `ANTHROPIC_API_KEY` (or an auth token, base URL, Bedrock/Vertex/Foundry switch, OAuth token,
  gateway token or credential-file-descriptor variable) is in the environment Mythra inherits, Claude Code's
  documented precedence uses it instead of the user's claude.ai subscription. The user is billed on an API
  key or a third-party cloud without knowing, and Mythra still shows "Subscription".
- Handling: Build the child environment from scratch for every Claude process (turns, probes, model
  catalog, login, usage). Remove the whole override list in 1x `configure_claude_subscription`
  (about 60 variables, including `ANTHROPIC_*`, `CLAUDE_CODE_USE_*`, `CLAUDE_CODE_OAUTH_*`, `AWS_*`,
  `GOOGLE_APPLICATION_CREDENTIALS`, `*_FILE_DESCRIPTOR`, `ANTHROPIC_DEFAULT_*_MODEL`). Under API-key
  billing, add back only the key saved in the OS credential store as `ANTHROPIC_API_KEY` (M3.32: the
  user's own entry, CLAUDE-076, with the subprocess scrub, CLAUDE-077); an inherited key is dropped under
  either billing. Never infer the billing choice from the environment, and never fall back from one
  billing to the other when a credential is missing. Settings shows a warning when any override is present in Mythra's own environment
  (1x `claude_credential_override_present`). With the SDK, pass a complete `env` object: the SDK forwards
  whatever it is given.
- Proof: a unit test that builds the env from a parent env containing every listed variable and asserts
  none survive; plus CLAUDE-002's fixture.
- Last known versions: CLI 2.1.331; list current at 1.x 1.37.3.
- Removal condition: never. Re-check the list against each CLI's env-var reference when bumping the
  supported version.
- Source: 1x `src-tauri/src/lib.rs:5991` (`configure_claude_subscription`), `lib.rs:6078`
  (`claude_billed_command`), `lib.rs:6384`, `src-tauri/src/provider_auth.rs:17-22`, `provider_auth.rs:468-478`;
  `docs/accounts-and-billing.md`.

### CLAUDE-002 — Trust only the account the running process reports, before any user content
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: Env stripping is not enough. Managed policy, a saved gateway, a Console login or a
  long-lived OAuth token from settings can still win, and an `auth status` check in a separate process is
  stale by the time the turn's process starts. A wrong credential bills real money on the first prompt.
- Handling: Read the account from the turn process's own `initialize` answer (SDK: `initializationResult()`
  / `accountInfo()`, to be confirmed in M0.10) and refuse before the prompt is yielded. Rules from
  1x `validate_claude_initialized_account`:
  - No `account` object → refuse as *Unreported*. A malformed field type → *Unreported*.
  - `apiProvider` absent (CLI < 2.1.77) is tolerated; `"firstParty"` is fine; any other string → refuse
    as *Provider*.
  - Subscription selected: refuse if `apiKeySource` is present and not `"none"`, or `tokenSource` is
    present and not `"claude.ai"` / `"none"`. Then require `subscriptionType` non-empty **or**
    `tokenSource == "claude.ai"`. Current CLIs send `subscriptionType` and deliberately omit
    `tokenSource` for subscription OAuth. `tokenSource == "none"` with nothing else → *NoCredential*.
  - API key selected: admit only `apiKeySource == "ANTHROPIC_API_KEY"`. A stored claude.ai login still
    shows up as `tokenSource` beside an overriding key, so it does not disqualify; any other key source →
    *Credential*. No key source while the sign-in would pay (a `subscriptionType`, `tokenSource ==
    "claude.ai"` or an account) → *KeyNotUsed* (M3.32, CLAUDE-076); nothing at all → *NoCredential*.
  - Each refusal has its own user message (1x `ClaudeStartRefusal::message`). A refused process is killed
    and the run is recorded as **never sent**.
  This is PLAN §2's "subscription combined with an overriding `apiKeySource` is refused".
- Proof: table test over recorded `initialize` answers: subscription clean; subscription +
  `apiKeySource: "ANTHROPIC_API_KEY"`; subscription + `apiKeySource: "/login managed key"`; Console login;
  Bedrock (`apiProvider: "bedrock"`); missing `account`; `tokenSource: "none"`; API-key clean.
- Last known versions: CLI 2.1.331 (fields stable since at least 2.1.77).
- Removal condition: never; update the rules if the account schema changes.
- Source: 1x `src-tauri/src/lib.rs:2346-2417`, `lib.rs:2419-2436`, `lib.rs:2450-2488`, refusal texts at
  `lib.rs:2304-2340` (enum `ClaudeStartRefusal`); T3 `provider/ClaudeProvider.ts:181-226`,
  `provider/ClaudeProvider.ts:672-690`.

### CLAUDE-003 — Settings files can inject credentials that beat the process env
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: A user, project or local `settings.json` can carry `env.ANTHROPIC_API_KEY`, an
  `apiKeyHelper`, an `ANTHROPIC_BASE_URL` or hooks. T3 notes that "a user's settings.json env beats the
  process env in Claude Code", so stripping the process env does not protect billing when settings load.
  Project settings also come from whatever repo the user opens.
- Handling: 1.x ran every process with `--setting-sources ""` (no user/project/local settings), which also
  hid user custom agents, `showThinkingSummaries` and hooks. With the SDK, set `settingSources: []`
  explicitly (do not rely on the default), keep CLAUDE-002's check as the backstop, and put anything Mythra
  needs (compaction, thinking display) in the SDK `settings` object. Managed policy still applies and is
  authoritative. If 2.0 later loads user settings for skills or plugins, CLAUDE-002 must still refuse.
- Proof: spike fixture with a temp `CLAUDE_CONFIG_DIR` whose `settings.json` sets `env.ANTHROPIC_API_KEY`;
  assert the process reports `apiKeySource` and is refused, or that `settingSources: []` ignores it.
- Last known versions: CLI 2.1.331; SDK 0.3.321 (T3 passes `["user","project","local"]` explicitly).
- Removal condition: never.
- Source: 1x `src-tauri/src/lib.rs:8553-8554`, `lib.rs:6336-6342` (comment on `showThinkingSummaries`);
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:2717-2718`, `ClaudeAdapter.ts:6592`,
  `provider/ClaudeProvider.ts:235-239`.

### CLAUDE-004 — The signed-in account can change under a running or idle process
- Status: deferred (M1.4: the engine keeps the auth generation and binds each send to the account; the adapter already reports each session's `auth.fingerprint`)
- Seen in: 1.x 1.37.3
- Symptom: The user runs `claude auth login` in a terminal, or signs in to another account, while Mythra
  shows the old one. A message queued or typed under account A runs on account B. A process kept warm
  under A keeps serving later turns.
- Handling: Keep an **auth generation**. Sign-in, sign-out, billing change and key change advance it. A
  process is bound to the account its own `initialize` reported (email and organization, lowercased; a
  partial identity is never reused). Each send snapshots generation + account + the email the UI showed,
  and is refused (never sent) if any of them changed before the prompt is written; the check is repeated at
  the last write boundary. A reported account that conflicts with the shown one retires every live session
  and rechecks in the background. An external `claude auth` change is only noticed at the next check, so
  verified status is cached for at most 60 s.
- Proof: lifecycle-table test: send under generation N, publish generation N+1 before the prompt write,
  assert `never sent` and the session closed.
- Last known versions: n/a (app logic around CLI behaviour).
- Removal condition: never.
- Source: 1x `src-tauri/src/lib.rs:6405-6630`, `src-tauri/src/claude_warm.rs:79-155`,
  `src-tauri/src/provider_auth.rs:417-437`.

### CLAUDE-005 — `claude auth status` output is messy and its exit code matters
- Status: deferred (the sign-in flow, which has no plan item yet; detection reads the initialize answer's account instead of `auth status`)
- Seen in: 1.x 1.37.3
- Symptom: The JSON can be preceded by an update banner or deprecation notice, and long values wrap in a
  narrow terminal. Signed out exits **1** with `loggedIn:false, authMethod:"none"`. Before 2.1.300 a Console
  login was reported as `authMethod:"claude.ai"` plus an `apiKeySource` ("/login managed key"). A stuck
  keychain prompt can hang the probe.
- Handling: Parse the outermost `{…}`, then retry with wrapped lines rejoined. Treat exit 1 as signed out
  only with exactly that shape; any other non-zero exit is "unverified". Subscription requires
  `authMethod:"claude.ai"`, `apiProvider:"firstParty"` and no `apiKeySource`. Time out after 15 s and
  report unverified, never signed in. Run it with the stripped env (CLAUDE-001) and `--setting-sources ""`.
  With the SDK, prefer an initialize-only probe (CLAUDE-063) and keep `auth status` for the settings screen.
- Proof: parser tests on recorded stdout: plain, banner-prefixed, wrapped, signed-out exit 1, pre-2.1.300
  Console shape.
- Last known versions: CLI 2.1.331.
- Removal condition: when Settings stops calling `auth status`.
- Source: 1x `src-tauri/src/lib.rs:6403`, `lib.rs:6633-6687`.

### CLAUDE-006 — claude.ai connectors are loaded into every turn
- Status: active
- Seen in: 1.x 1.37.3, measured on CLI 2.1.331
- Symptom: Without opting out, the CLI loads the account's claude.ai connectors (Gmail, Slack, Drive…).
  On 2.1.331 that added about 138k tokens of tool schemas to every turn and gave coding agents access to
  the user's mail. Connectors are discovered outside the filesystem MCP config, so `--strict-mcp-config`
  alone does not remove them.
- Handling: Set `ENABLE_CLAUDEAI_MCP_SERVERS=false` in the child env for turns, probes and helpers, and use
  strict MCP config (CLAUDE-041). If 2.0 ever offers connectors, make it an explicit per-thread opt-in.
- Proof: spike check that `system/init` lists no `claude.ai *` MCP servers with the variable set.
- Last known versions: CLI 2.1.331; T3 does the same in its probe.
- Removal condition: never (it is a product decision as much as a quirk).
- Source: 1x `src-tauri/src/lib.rs:8546-8550`, `lib.rs:6307-6310`, `lib.rs:7388`;
  T3 `provider/ClaudeProvider.ts:291-293`.

### CLAUDE-007 — Host-session variables leak a parent Claude session into ours
- Status: active
- Seen in: T3 f04f0d90
- Symptom: When Mythra (or its engine) is started from a Claude Code session, variables such as
  `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_SOCKET`/`_TOKEN`, `CLAUDE_EFFORT`,
  `CLAUDE_PID`, `CLAUDE_AGENT_SDK_VERSION` are inherited, and the spawned CLI behaves as part of that
  session (its id, messaging socket, effort). `ELECTRON_RUN_AS_NODE` from a Node-in-Electron host makes any
  Electron app the agent starts exit immediately.
- Handling: Delete T3's `CLAUDE_HOST_SESSION_VARIABLES` list and `ELECTRON_RUN_AS_NODE` from the child env
  (falls out naturally if CLAUDE-001 builds the env from an allowlist).
- Proof: env-builder unit test with those variables present.
- Last known versions: T3 f04f0d90.
- Removal condition: never.
- Source: T3 `provider/Drivers/ClaudeHome.ts:52-85`.

### CLAUDE-008 — Use `CLAUDE_CONFIG_DIR`, never `HOME`, for a separate profile
- Status: active
- Seen in: T3 f04f0d90
- Symptom: Changing `HOME` to isolate a Claude account hides the macOS Keychain credentials, so the
  subscription login disappears.
- Handling: If 2.0 supports several Claude accounts or profiles, set `CLAUDE_CONFIG_DIR` and leave `HOME`
  alone. Sessions are only resumable within the same config dir.
- Proof: Mac-only manual check in M3.
- Last known versions: T3 f04f0d90.
- Removal condition: never.
- Source: T3 `provider/Drivers/ClaudeHome.ts:37-50`, T3 `docs/user/providers-claude.md` ("Multiple accounts").

### CLAUDE-009 — Subscription sign-in flow
- Status: active (M3.38 extra accounts; U2 the user's own sign-in too)
- Seen in: 1.x 1.37.3; T3 f04f0d90; 2.0 checks on the PC, CLI 2.1.346 (M3.38) and 2.1.357 (U2)
- Symptom: `claude auth login` is interactive. On Windows a GUI process has no console, so the CLI's
  prompts and diagnostics are invisible unless it gets one. The browser flow can hang forever: the CLI
  opens the browser, prints the link, and waits at "Paste code here if prompted >". Billing must not
  change during the flow.
- Handling: Mythra runs `claude --setting-sources "" auth login --claudeai` (never `--console`, never a
  logout) in a pty with the environment that sign-in's sessions get. An extra account's has its
  `CLAUDE_CONFIG_DIR` (CLAUDE-008). The user's own has none unless the user set it: naming the default
  folder moves `.claude.json` and the macOS keychain entry. The pty's text is folded behind "Browser
  didn't open?", where a code can be pasted. The sign-in is offered whatever pays, and changes nothing
  about it. It counts as done only when the login exited with 0 and a detection made after that says
  ready: an account that was fine all along proves nothing. Cancel closes the pty, and one nobody
  finishes stops after 10 minutes. The CLI writes its credentials only at the end, so either leaves the
  sign-in there was. 1.x used a 300 s deadline and held the billing write lock; T3 sets `BROWSER=true`
  and pipes a pasted code to stdin.
- Proof: `packages/provider-claude/src/sign-in.test.ts` (arguments and environment);
  `apps/engine/src/features/account-signin.test.ts` (done, failed, cancelled). Live check 2026-12-29 with
  CLI 2.1.357 in a throwaway `CLAUDE_CONFIG_DIR` with made-up credentials and no browser: it printed the
  link, refused a wrong code, and after Ctrl+C (exit 130) the credentials were unchanged. No sign-in was
  completed.
- Last known versions: CLI 2.1.357.
- Removal condition: if the SDK gains a login API.
- Source: 1x `src-tauri/src/lib.rs:7234-7300`, `src-tauri/src/process_launch.rs:28-46`;
  T3 `provider/ClaudeAuth.ts:24-30`, `ClaudeAuth.ts:176-240`.

---

## Turn boundaries, results and steering

### CLAUDE-010 — A `result` does not end the turn while steers or background agents are pending
- Status: active
- Seen in: 1.x, verified against CLI 2.1.316 (Morgan, 2026-11-01)
- Symptom: Two failures that felt like "steering is ignored". (1) A steered message is only read between
  the parent's steps, so it can still be queued when the parent writes its `result`; ending the turn at
  that result closed stdin and dropped the steer. (2) Native sub-agents running in the background let the
  parent write a `result` while they still work; the parent resumes by itself when they report back.
  Closing at the first result loses their output and the resumed answer.
- Handling: Hold a root `result` (show it as intermediate) while any steer is unanswered or any
  background **local agent** is running. Release it when the parent starts another query (a root
  assistant or `message_start`, or `system/status` `requesting`/`compacting`), until that query's own
  result or an answer that asks for no tool: a command it runs can be silent for minutes, which isn't
  quiet, and a Stop then waits for the interrupted query's result. Otherwise end the turn
  after a quiet spell with no background agents (5 s if all steers answered, 20 s if one is still
  unanswered, in case the CLI never reports it). Stop always ends at the next result. A held result is
  only used as the outcome if the process then exits cleanly; T3 also settles on a held result if Claude
  drops the steer instead of starting it. With the SDK the stream simply continues after a `result`, so
  the same rule decides when a Mythra run is terminal.
- Proof: replay fixtures: (a) steer written just before `result`, lifecycle `started` arrives after it;
  (b) `background_tasks_changed` with one `local_agent`, parent `result`, then a resumed parent answer.
  "isn't quiet while Claude works on after a held result" in `packages/provider-claude/src/parser.test.ts`
  runs a silent command after each, with hand-written frames in the order of `subagents-on.jsonl`.
- Last known versions: CLI 2.1.331.
- Removal condition: if the SDK exposes an explicit "session idle" signal that covers both cases.
- Source: 1x `src-tauri/src/lib.rs:1701-1708`, `lib.rs:1743-1874`, `lib.rs:8855-8889`, `lib.rs:9100-9116`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:5913-5920`; 1x `src/lib/claudeEvents.ts:140-142`.

### CLAUDE-011 — Steer delivery is confirmed by `command_lifecycle`, keyed by the UUID we send
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: Writing a steer only means it is queued. Claude reads it between steps, and holds it behind a
  running foreground tool call without saying so. Stop drops an unread steer. A lifecycle event can
  arrive before the send call returns its id. A result can echo only a steer's UUID.
- Handling: Give every user message a `uuid`; track `queued → started → completed|cancelled|discarded|
  refused` per UUID; show "waiting" until `started`. Cache lifecycle states briefly so an early event is
  not lost. Results naming a steer's UUID (`user_message_uuid`) belong to this run. If a steer is still
  unread at Stop or exit, requeue it for the next turn rather than asking the user to resend (T3). Only
  accept steers after the original prompt has been written (1x `input_ready`); before that the send is
  **never sent**.
- Proof: replay fixture with lifecycle before the steer-ack, and one where Stop drops a queued steer.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:1786-1800`, `lib.rs:2141-2166`, `lib.rs:9444-9476`,
  `src/lib/claudeEvents.ts:1161-1171`, `src/lib/engine/turnRunner.ts:1157-1158`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:5897-5912`.

### CLAUDE-012 — "Send now" needs a capability and moves work to the background
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: Older CLIs treat a send-now interrupt (`interrupt` with `send_now:true, message_uuid`) as a
  plain interrupt, cancelling the turn. A running shell or sub-agent takes about 3 s to become movable to
  the background. Priority `now` can interrupt a reply or a tool that cannot move.
- Handling: Offer send-now only when `system/init.capabilities` includes `interrupt_send_now_v1`. The CLI
  rechecks the named message, so a racing lifecycle cannot cut off an answer. T3 sends steers with SDK
  `priority: "next"` and, after 3 s of an unread steer behind a shell or sub-agent, calls
  `query.backgroundTasks(toolUseId)` (retry window 15 s). Choose one of these in M3 and fixture it.
- Proof: fixture of `system/init` without the capability → send-now refused; spike check of
  `backgroundTasks()`.
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: when the minimum supported CLI always has the capability.
- Source: 1x `src-tauri/src/lib.rs:1797-1799`, `lib.rs:1834-1838`, `lib.rs:2168-2211`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:487-488`, `ClaudeAdapter.ts:16644-16645`,
  `ClaudeAdapter.ts:11037`; T3 `docs/user/providers-claude.md` ("Steering").

### CLAUDE-013 — Slash-prefixed text is held for its own turn
- Status: active
- Seen in: T3 f04f0d90
- Symptom: Claude holds a prompt starting with `/name` (skill or command) for a separate turn even at
  `next` priority, so a steer like that sits unread until the running turn ends. A path such as
  `/src/foo` is also slash-prefixed.
- Handling: Route slash-command sends to a new turn, not a steer. Send a path-like first word
  (`^/[^\s/]*/`) literally (T3 sets `client_composed: true`).
- Proof: unit test on the classifier; replay fixture of a held slash steer.
- Last known versions: SDK 0.3.321.
- Removal condition: none expected.
- Source: T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:6795-6800`, `ClaudeAdapter.ts:16655-16659`.

### CLAUDE-014 — Stop: interrupt, then a bounded grace, then kill the tree
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: A cooperative interrupt may take seconds (the CLI finishes an in-flight tool and writes its
  `result`), or never land (wedged process, backpressured stdin). A Stop that waits on stdin can hang
  forever. A CLI waiting on a held tool call may never acknowledge an interrupt.
- Handling: Latch Stop first (`stop_requested`; it is honoured even during startup and overrides
  CLAUDE-010's holds), start a 10 s deadline **before** writing the interrupt, then call
  `query.interrupt()`. If the write fails, the process is dead or wedged: cut it off at once. At the
  deadline kill the whole tree (CLAUDE-016). T3 offers "Force stop" after 10 s and uses `close()` instead
  of interrupt when the CLI is blocked on a tool call it cannot answer. Only an explicit Stop makes an
  exit a user stop; a health check racing the exit must not relabel a crash as "Stopped". Background
  sub-agents die with the process.
- Proof: subprocess-fake test: interrupt never acknowledged → tree killed at 10 s and run `stopped`;
  stdin write error → immediate cutoff.
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:1695-1699`, `lib.rs:9517-9560`, `src/lib/claudeEvents.ts:1697-1700`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:484-485`, `ClaudeAdapter.ts:12785-12787`.

### CLAUDE-015 — The `result` arrives before the transcript is saved
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: The CLI can emit `result` before its asynchronous session save finishes. Killing it at the
  result, or starting a `--resume` of the same session at once, races that save: the next turn resumes
  a truncated history, or two writers touch one session file. Claude flushes transcript writes about every
  100 ms (T3).
- Handling: After a terminal result, close input and let the process exit on its own, draining (not
  forwarding) stdout, for up to 10 s; only then kill. Keep the thread's session slot held until the process
  is reaped, so a queued follow-up's resume waits. A long-lived 2.0 session avoids most of this, but it
  applies whenever a session is closed and resumed (idle release, settings change, engine restart).
- Proof: subprocess fake that writes `result`, then takes 2 s to exit; assert the next open waits.
- Last known versions: CLI 2.1.331.
- Removal condition: if the CLI documents that `result` implies a flushed transcript.
- Source: 1x `src-tauri/src/lib.rs:1705-1708`, `lib.rs:2243-2280`, `lib.rs:9117-9126`, `lib.rs:9317-9328`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:473-476`.

### CLAUDE-016 — Grandchildren keep pipes open; kill the whole tree
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: Shells, MCP servers and language servers started by the CLI inherit its stdout/stderr. After
  the CLI exits, the pipe stays open, EOF never comes, and the thread's slot is held forever (queued
  follow-ups block). Killing only the direct child leaves MCP grandchildren and detached jobs running.
- Handling: Never use pipe EOF as the exit signal: poll the direct child when output is idle (1 s). Give
  stderr only 1 s after exit, then abort it. Put every Claude process tree in a Windows Job Object
  (`mythra-spawn`, PLAN §2) or a process group on macOS, and kill the tree on stop, shutdown and engine
  exit. 1.x used `taskkill /T /F` and kept a "tree cutoff confirmed" receipt because a reaped tree cannot
  be inspected on Windows. The SDK only kills its direct child, so this stays our job; use
  `spawnClaudeCodeProcess` to launch through `mythra-spawn`.
- Proof: Windows launch fixture: CLI fake spawns a grandchild that holds stdout and sleeps; assert the run
  settles within 2 s of the fake's exit and the grandchild is gone.
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: never.
- Source: 1x `src-tauri/src/lib.rs:1301-1335`, `lib.rs:8905-8927`, `lib.rs:9394-9403`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:489-497`, `ClaudeAdapter.ts:515-523`,
  `ClaudeAdapter.ts:1905`.

### CLAUDE-017 — The `result` envelope can be missing after a clean `end_turn`
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: Some short, alias-selected turns exit after the assistant's `stop_reason: "end_turn"` without
  writing the final `result`. The UI shows "no result" for a turn that did answer.
- Handling: Treat a still-standing root `end_turn` as recovery evidence, never as a boundary. It
  counts only if: the message is root (`parent_tool_use_id` null), not an API error (`error` null and
  `isApiErrorMessage` not true), contains no `tool_use`, nothing reopened the turn afterwards (tool result,
  user message, control request, new `message_start`), the prompt had started, no Stop or pending hold,
  and the process exited **successfully**. Then synthesize a success result tagged as recovered, naming
  the exact assistant message id and its full text. Anything else becomes "Run ended without a confirmed
  result".
- Proof: replay fixtures: end_turn then clean exit (recovered); end_turn then crash (failed); end_turn,
  tool_result, exit (failed).
- Last known versions: CLI 2.1.331.
- Removal condition: when a fixture shows the result is always written.
- Source: 1x `src-tauri/src/lib.rs:2678-2795`, `lib.rs:9070-9089`, `lib.rs:9353-9393`,
  `src/lib/claudeEvents.ts:1561-1622`, `docs/features/provider-recovery.md` ("When a turn goes quiet").

### CLAUDE-018 — A resumed process can finish restored work before our prompt
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: After `--resume`, the CLI can first finish restored background notifications. That produces
  output, and a zero-turn result (`subtype:"success"`, `is_error:false`, `num_turns:0`, empty `result`),
  before our prompt starts. Taking that result as ours ends the turn early with no answer. A
  task-notification "wake" result (`origin.kind: "task-notification"`) can likewise precede or follow a
  real turn.
- Handling: Attribute output to the prompt only after its `command_lifecycle` reports `started` (or by
  matching `user_message_uuid`). Ignore empty zero-turn success results while our prompt is pending.
  Errors still end the turn. T3 treats empty task-notification successes as ending no turn and gives wake
  turns a 2-minute start deadline.
- Proof: replay fixture: resume → restored notification → zero-turn result → our lifecycle `started` →
  real answer.
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:2581-2676` (`ClaudeTurnBoundary`), `lib.rs:9041-9069`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:5450-5473`, `ClaudeAdapter.ts:469-471`.

### CLAUDE-019 — A live session may start work on its own while idle
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: A kept-open process can begin work without a user turn (a background task notification, a
  wake). That work is billed with no run to own it, and its output could be attributed to the next send.
- Handling: Between runs, classify idle output: `stream_event`, `assistant`, `user`, `result`,
  `control_request`, lifecycle `queued`/`started`, `system/init`, `system/status`
  `requesting`/`compacting` are activity; lifecycle `completed` and rate-limit notices after a result are
  not. 1.x killed a warm process that showed activity. 2.0 keeps sessions open by design (PLAN §2), so it
  must decide in M3 whether idle activity becomes a visible system-started run or kills the session; it
  must never be folded into the next user run.
- Proof: replay fixture of a `task_notification` arriving 30 s after a result with no prompt.
- Last known versions: CLI 2.1.331.
- Removal condition: never.
- Source: 1x `src-tauri/src/claude_warm.rs:40-45`, `claude_warm.rs:638-657`, `src-tauri/src/lib.rs:2612-2618` (`foreign`),
  `lib.rs:8971-8982`.

### CLAUDE-020 — Only results that name our prompt can end our run
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: On a process that has served earlier turns, a `result` that names no prompt (or another one)
  cannot be attributed. Taking it would show someone else's answer and usage.
- Handling: A long-lived session is only acceptable from a CLI that reports `command_lifecycle` for our
  UUIDs, names `user_message_uuid` on each result, and gives per-result usage
  (`model_usage_since_last_result`). If a later result names nothing, stop the session and fail the run
  rather than guess. Check these on the first turn of every session.
- Proof: replay fixture of an unattributed result on a second turn → run failed, session closed.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:2621-2635`, `lib.rs:9042-9064`, `lib.rs:9090-9101`.

### CLAUDE-021 — Result usage can be cumulative on a long-lived process
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: On some engine paths a result's `usage` is the process's cumulative total (the sum of its
  `modelUsage`), so the second prompt on a kept process counts the first again. After `--resume`,
  `modelUsage` is cumulative for the session while `result.usage` covers only this turn (seen on 2.1.283).
  Before 2.1.280 a resumed session's model ledger restarted at zero per process. On 2.1.331 usage was
  already per turn in the observed path. Streamed `message_delta` usage is cumulative per message, and
  null fields keep the `message_start` values.
- Handling: If `usage` equals the sum of `modelUsage` but not the sum of `model_usage_since_last_result`,
  restate `usage` (and the cache 5m/1h split, thinking tokens, web searches) from the per-result numbers
  and drop `iterations`. Attribute a remainder to a model only when a single model reconciles. Steered
  segments' usage is excluded from the final result, so bill them separately (T3).
- Proof: unit tests on recorded results (1x has one in `claude_warm.rs` tests); Usage panel test with two
  turns on one session.
- Last known versions: CLI 2.1.331.
- Removal condition: when fixtures from the minimum CLI show per-result usage everywhere.
- Source: 1x `src-tauri/src/claude_warm.rs:784-846`, `claude_warm.rs:1193-1215`,
  `src/lib/claudeEvents.ts:415-446`, `claudeEvents.ts:521-545`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:440`, `ClaudeAdapter.ts:5514-5518`,
  `ClaudeAdapter.ts:5879-5884`.

### CLAUDE-022 — Completion can beat the start reply; the busy slot can outlive the result
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: The terminal event can reach the UI before the start call returns, or arrive while no client is
  listening. The CLI's result and Windows process-tree teardown used to cross: a queued follow-up started
  on completion was refused as "already working" and painted as a failed turn.
- Handling: Record each run's terminal event as a receipt keyed by exact (thread, run) **before**
  releasing the slot; release the slot before emitting so a follow-up is not refused; a late exit of a
  stopped predecessor must never overwrite its successor's receipt. In 2.0 this is PLAN's "completion can
  arrive before the start reply" lifecycle rule; keep one bounded retry for a busy slot.
- Proof: lifecycle-table test where the result is delivered before `started`.
- Last known versions: n/a (app ordering).
- Removal condition: never.
- Source: 1x `src-tauri/src/lib.rs:1576-1631`, `lib.rs:9360-9370`, `lib.rs:9426-9431`,
  `src/lib/engine/turnRunner.ts:2423-2427`, `turnRunner.ts:2598-2608`.

### CLAUDE-023 — Error results carry `errors[]`, not `result`
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: SDK error results may have no `result` text and put the reason in `errors[]` (strings).
  Showing `result` gives an empty or generic error.
- Handling: Use `result` if non-empty, else join the string entries of `errors[]`, else a generic message.
  Never stringify arbitrary objects. The SDK's exit error appends the CLI's stderr tail to `message`.
- Proof: replay fixture of an error result with only `errors[]`.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src/lib/claudeUsageLimit.ts:6-13`; T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:982`.

### CLAUDE-024 — Unsupported model versions fail with a specific 400
- Status: active
- Seen in: T3 f04f0d90
- Symptom: A model newer than the CLI fails with `API Error: 400 Claude Code X.Y.Z does not support this
  model; version A.B.C or newer is required.` The model that actually runs can also differ from the
  request (for example an organization disallows it).
- Handling: Match that message and say which version the model needs and where to update. Record the executed model from the
  assistant messages, not the requested one.
- Proof: unit test on the regex with a recorded result.
- Last known versions: SDK 0.3.321.
- Removal condition: none expected.
- Source: T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:5511-5512`, `ClaudeAdapter.ts:5923-5924`.

---

## Streaming, messages and thinking

### CLAUDE-025 — One assistant envelope per content block, all under one message id
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: The CLI emits a separate `assistant` envelope for each content block (thinking, text,
  tool_use), all with the same `message.id`. An envelope with several blocks is the message so far.
  Replacing on every envelope loses earlier blocks; appending a multi-block envelope duplicates them.
- Handling: Single-block envelope with the current id → append its block. Multi-block envelope →
  replace. A different id → new message. A `message_start` with no id gets a fresh local row id, so a
  later message never lands in a finalized row.
- Proof: replay fixture of a thinking + text + tool_use message; assert one message with three blocks.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:2700-2747`, `src/lib/claudeEvents.ts:27-42`, `claudeEvents.ts:234-236`.

### CLAUDE-026 — Thinking text is empty in print mode unless requested
- Status: active
- Seen in: 1.x, CLI 2.1.331 (inspected 2026-12-07)
- Symptom: With stream-json in print mode the CLI sends empty thinking blocks. `showThinkingSummaries`
  in settings is read only interactively (and is skipped anyway with no setting sources). High-effort
  turns then show a bare "Thinking" for many seconds.
- Handling: Pass `--thinking-display summarized` (present in 2.1.322, 2.1.329 and 2.1.331; 2.1.322 is the
  oldest verified, not the introduction). T3 sets SDK `thinking: {type:"adaptive", display:"summarized"}`,
  adds `showThinkingSummaries: true` to the SDK settings and passes the flag through `extraArgs`. Native
  sub-agents inherit the display. Changing thinking on/off needs a new process (T3). A block with no text
  creates no reasoning row. The first thinking delta is emitted unbatched.
- Proof: spike fixture with a high-effort prompt; assert non-empty `thinking_delta`.
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: if summaries become the print-mode default.
- Source: 1x `src-tauri/src/lib.rs:6136-6141`, `lib.rs:6336-6342`, `lib.rs:8578-8581`,
  `src/lib/claudeEvents.ts:43-50`; T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:2509-2518`,
  `ClaudeAdapter.ts:2748-2753`, `ClaudeAdapter.ts:2844-2855`.

### CLAUDE-027 — Partial messages: batch deltas, but not the first one
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: With partial messages on, `stream_event` deltas arrive at a very high rate. Forwarding each
  one floods the UI; batching everything delays first text by a tick.
- Handling: Enable `includePartialMessages`. Coalesce deltas (about 25 ms or a size threshold, PLAN
  §2 batches text about every 50 ms) and flush before any non-delta message so order is preserved. Emit the
  first root text delta and first root thinking delta immediately. A cutoff can arrive after cumulative
  output usage but before `message_stop`; keep the observed tokens as a lower bound.
- Proof: ordering test: deltas, tool_use envelope, deltas → applied in order.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:8828-8843`, `lib.rs:9009-9038`, `src/lib/claudeEvents.ts:415-418`.

### CLAUDE-028 — Unparseable stdout lines must not end the run
- Status: obsolete-with-sdk
- Seen in: 1.x 1.37.3
- Symptom: The CLI can print a non-JSON line (banner, warning) on stdout.
- Handling: 1.x logged a diagnostic and continued. The SDK parses the stream; keep a test that a
  malformed line in a replay does not crash the adapter.
- Proof: replay fixture with one garbage line.
- Last known versions: CLI 2.1.331.
- Removal condition: delete after M0.10 confirms the SDK tolerates it.
- Source: 1x `src-tauri/src/lib.rs:8953-8970`.

### CLAUDE-029 — Startup can deadlock on full pipes
- Status: obsolete-with-sdk
- Seen in: 1.x 1.37.3
- Symptom: The CLI may write before it reads. If stdout is not drained while the initialize request and
  prompt are written, a full pipe stops it reading stdin and the write never completes.
- Handling: 1.x drained stdout and stderr (bounded to 8 MiB) while writing startup input, with a 60 s
  deadline. The SDK owns the pipes; drain stderr ourselves if we supply `spawnClaudeCodeProcess`
  (T3 drains it even in its probe).
- Proof: covered by the subprocess fake that writes 1 MiB before reading.
- Last known versions: CLI 2.1.331.
- Removal condition: delete after M0.10.
- Source: 1x `src-tauri/src/lib.rs:2282-2297`, `lib.rs:2490-2566`, `lib.rs:8713-8726`;
  T3 `provider/ClaudeProvider.ts:254-260`.

### CLAUDE-030 — Iterate the `Query` object, not its raw generator
- Status: active
- Seen in: T3 f04f0d90
- Symptom: Calling `return()` on the raw async generator queues behind a pending CLI read and deadlocks
  interruption.
- Handling: Iterate `query` itself (`{ [Symbol.asyncIterator]: () => query }`).
- Proof: adapter test with the SDK fake: interrupt while a read is pending resolves.
- Last known versions: SDK 0.3.321.
- Removal condition: if the SDK fixes generator `return()`.
- Source: T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:1177-1180`.

---

## Control requests and permissions

### CLAUDE-031 — Every control request needs an answer
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: A newer CLI can send a `control_request` subtype Mythra does not implement (a hook callback, a
  new permission variant, an MCP elicitation). A CLI blocking on the reply stalls the turn until it is
  killed.
- Handling: Answer unknown subtypes with an error and show a warning row. With the SDK, supply every
  callback it offers (`canUseTool`, `onElicitation`, `onUserDialog`, hooks) or an explicit refusal, and
  treat any unknown permission request as **deny** (PLAN: "unknown permission requests fail closed").
- Proof: replay fixture with an unknown control subtype → error response written, run continues.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:9796-9829`, `src/lib/claudeEvents.ts:1358-1370`.

### CLAUDE-032 — Answer only requests this process issued; honour cancellations
- Status: obsolete-with-sdk
- Seen in: 1.x 1.37.3
- Symptom: A client could answer a request id the turn never issued, or answer twice; the CLI can cancel
  a pending request (`control_cancel_request`).
- Handling: 1.x tracked pending request ids per process and serialized replies. The SDK correlates
  `canUseTool` callbacks itself (its `signal` aborts on cancel). 2.0 still needs PLAN's "each approval can
  be claimed once, atomically" in the engine.
- Proof: engine test: two clients answer one approval → one wins.
- Last known versions: CLI 2.1.331.
- Removal condition: delete after M3 confirms abort-signal behaviour.
- Source: 1x `src-tauri/src/lib.rs:2218-2241`, `lib.rs:9175-9196`, `lib.rs:9764-9794`.

### CLAUDE-033 — `bypassPermissions` still routes some calls to the prompt
- Status: active
- Seen in: 1.x (Morgan, 2026-11-01)
- Symptom: In `bypassPermissions` mode the CLI still sends some tool calls to the permission prompt (its
  own safety checks on certain shell commands or protected paths). The user chose full access and is
  asked anyway.
- Handling: On full-access threads, auto-allow every `can_use_tool` request with its input unchanged,
  except `AskUserQuestion` and `ExitPlanMode`, which are questions for the user. Passing bypass needs both
  `--permission-mode bypassPermissions` and `--allow-dangerously-skip-permissions` (SDK:
  `allowDangerouslySkipPermissions: true`). The CLI refuses bypass when running as root (stderr only).
  The SDK warns when `canUseTool` meets bypass; that warning is noise.
- Proof: replay fixture of a bypass-mode `can_use_tool` → auto-allowed; `AskUserQuestion` → surfaced.
- Last known versions: CLI 2.1.331.
- Removal condition: if bypass stops prompting.
- Source: 1x `src-tauri/src/lib.rs:8022-8033`, `lib.rs:8063-8084`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:498-499`, `ClaudeAdapter.ts:1606-1608`.

### CLAUDE-034 — `dontAsk` suppresses `AskUserQuestion`; read-only needs manual mode plus auto-deny
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: Using `dontAsk` for a read-only thread also silences the model's questions to the user.
- Handling: Read-only threads use the normal (manual/default) mode and auto-deny every permission
  request except `AskUserQuestion`, with the message "This task is read-only." Unattended runs
  (schedules) deny everything, including questions, with an explanatory message.
- Proof: replay fixtures for read-only and unattended.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:8022-8061`, `lib.rs:8086-8106`.

### CLAUDE-035 — Containment needs an allowlist, not a deny list
- Status: active (second opinions, M4.7; threads and managed children get every tool but those that start
  a sub-agent, CLAUDE-081)
- Seen in: 1.x 1.37.3
- Symptom: Deny lists rot. `Task` was renamed `Agent` in 2.1.63, and `Workflow`, cron, remote-trigger and
  peer-messaging tools were added later, so fan-out routes leaked through. A `context: fork` Skill and user
  slash commands start a forked child without going through the Agent gate. The CLI warns on stderr for
  unknown names in `--disallowedTools`.
- Handling: A session that may only read (`OpenOptions.readsOnly`, a second opinion) gets the SDK `tools`
  allowlist `Read, Glob, Grep`, so no allow rule and no new tool can add one. It loads the user's own
  settings but not the folder's (`settingSources: ["user"]`), whose hooks would run commands whatever
  the tools are, and no MCP server but Mythra's (`strictMcpConfig`, except under managed MCP). Its
  permission mode denies whatever still asks (CLAUDE-034). For managed children, if they're ever to be
  held tighter than by their permission mode: pass an explicit built-in allowlist too (`--tools` / SDK
  `tools`) and a deny list as defence in
  depth (`Skill, Agent, Task, Workflow, Task*, SendMessage, SendUserMessage, ListAgents, ListPeers,
  Cron*, ScheduleWakeup, RemoteTrigger`), only names the CLI still knows. Read-only also removes Bash,
  BashOutput, KillShell, PowerShell, Write, Edit, NotebookEdit, WebFetch, WebSearch. Pass
  `--disable-slash-commands`. MCP tools are not governed by `--tools`, so Mythra's own MCP tools still
  reach Claude. Turning Claude Code's own sub-agents off needs none of its environment switches: the
  deny list of CLAUDE-081 held with agent teams and forked sub-agents switched on. These are
  harness boundaries, not a sandbox: a full-access shell can still launch another CLI.
- Proof: `setup.test.ts` ("gives a session that may only read three tools and none of the folder's
  settings") checks the options the SDK gets. A real session opened that way (M4.9, 2026-12-21, Haiku on
  the user's sign-in) said the same: `system/init` listed exactly `Glob, Grep, Read` and no MCP server,
  and the folder's own settings, which allowed Bash and ran a hook, did nothing.
- Last known versions: CLI 2.1.346.
- Removal condition: none expected; re-audit the tool list on each CLI bump.
- Source: 1x `src-tauri/src/lib.rs:7712-7853`, `lib.rs:7964-7977`, `docs/native-subagents.md`
  ("Enforcing the selected system").

---

## Sub-agents and background tasks

### CLAUDE-036 — Native child output shares the root stream
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: Native sub-agents run inside the root CLI process. Their assistant messages, partial streams
  and usage arrive on the same stream, and a child's final `end_turn` or `message_start` can be mistaken
  for the root's answer.
- Handling: Route anything with a non-null `parent_tool_use_id` to the sub-agent's activity, never to the
  root answer, run status or pending tool input. Child usage is still real and is recorded separately.
  `--forward-subagent-text` (1.x) makes complete child messages carry the actual model and parent tool id.
  Permission requests from children still arrive on the root channel.
- Proof: replay fixture with an Agent tool call and forwarded child text; assert the root answer is
  unchanged.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:2689-2701`, `lib.rs:7978-7990`, `src/lib/claudeEvents.ts:1238-1283`.

### CLAUDE-037 — `task_*` events are not sub-agent events
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: `task_started`, `task_progress`, `task_notification` and `background_tasks_changed` cover
  background shells, monitors and MCP work as well as agents. Counting them as sub-agents inflates the
  count. A resumed task can reuse its `task_id` and launch tool in a later turn. `background_tasks_changed`
  can list agents already counted by their lifecycle, and an empty level can precede the
  `task_notification`.
- Handling: Only a task with `task_type: "local_agent"`, `ambient` not true, `awaited` not true and a
  non-terminal status holds the parent (CLAUDE-010). Only a positive local-agent start, an actual
  Agent/Task tool call, or forwarded child output creates a sub-agent record. Use versioned activation ids,
  not bare task ids, to attribute outcomes. Any other running task keeps the session from being idle but
  does not hold the result.
- Proof: replay fixture with a background Bash and a background Agent in one turn.
- Last known versions: CLI 2.1.331 (fields verified in 2.1.312, .314, .316 schemas).
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:1820-1861`, `src/lib/claudeEvents.ts:1020-1080`,
  `docs/native-subagents.md` ("Enforcing the selected system"); T3
  `orchestration-v2/Adapters/ClaudeAdapter.ts:4404-4430`, `ClaudeAdapter.ts:7011-7018`.

### CLAUDE-038 — Native sub-agent version floors
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: Before 2.1.267 a custom child's `bypassPermissions` could override a non-bypass parent. Before
  the verified floor of 2.1.312, background-task metadata (`ambient`, `awaited`) was not proven, so a held
  result could not be trusted. Haiku 5.5 as a child needs 2.1.293; per-model compaction needs 2.1.288.
- Handling: Refuse native delegation below 2.1.267. Below 2.1.312 set
  `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` (children run in the foreground). Use the running process's
  version (CLAUDE-052), not a disk probe.
- Proof: unit test of the gate table.
- Last known versions: CLI 2.1.331.
- Removal condition: when the minimum supported CLI is above every floor.
- Source: 1x `src-tauri/src/lib.rs:6103-6118`, `lib.rs:7854-7889`, `lib.rs:7987-7993`,
  `docs/native-subagents.md` ("Supported native providers").

### CLAUDE-039 — Native sub-agent knobs are environment variables
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: Concurrency, depth and child model are not SDK options in 1.x's integration; inherited values
  from the user's shell silently change behaviour. Fork sub-agents inherit the parent's context and model,
  bypassing the chosen child model.
- Handling: Set `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1`, `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` (1–24,
  default 6), `CLAUDE_CODE_FORK_SUBAGENT=0`, `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=0`; a chosen child model
  via `CLAUDE_CODE_SUBAGENT_MODEL` + `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`, otherwise unset both. Child models
  `default`/`inherit` are refused. A sub-agent's system prompt nudge (1.x) asks Claude to start agents with
  `run_in_background: true` so the parent stays free to read steers.
- Proof: env-builder unit test.
- Last known versions: CLI 2.1.331.
- Removal condition: if the SDK exposes these as options.
- Source: 1x `src-tauri/src/lib.rs:1700`, `lib.rs:7864-7889`, `lib.rs:7978-8020`, `lib.rs:8246-8250`.

---

## Resume and sessions

### CLAUDE-040 — `--resume` restores the first recorded system prompt
- Status: active (confirmed on CLI 2.1.346: a resume with the default snapshot kept the first append; `snapshot: false` used the new one)
- Seen in: 1.x, CLI 2.1.257+
- Symptom: Recent CLIs restore the system prompt recorded at session start on `--resume`, ignoring changed
  or removed append text until compaction. Edited CLAUDE.md, instructions and delegation rules silently
  do not apply to resumed conversations.
- Handling: 1.x passed `--system-prompt-snapshot off` (2.1.257+) on first turns and resumes. T3 sends the
  append text through the SDK's initialize request, which "overwrites its CLI append text"; whether that
  also bypasses the snapshot on resume is not established. The M0.10 spike must resume a session with a
  changed `systemPrompt.append` and check what the model sees; pass the flag via `extraArgs` if needed.
- Proof: spike fixture: session 1 with append "A", resume with append "B", ask the model to quote it.
  The exactly-once fixture (`packages/provider-claude/src/exactly-once.test.ts`) proves each resumed
  process gets the engine's blocks once, in its initialize request, never in a user message.
- Last known versions: CLI 2.1.331.
- Removal condition: the spike shows SDK resumes use the current append.
- Source: 1x `src-tauri/src/lib.rs:6095-6100`, `lib.rs:6352-6382`, `lib.rs:7859`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:2740-2747`.

### CLAUDE-041 — Session ids: fresh vs resume, and a gone session
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: 1.x used the Mythra thread id as the Claude session id (`--session-id` first, `--resume=` later)
  and chose resume only if the transcript had an assistant message. A first turn that failed after the CLI
  saved its session left an id that could not be reused fresh. A fresh id may already have a transcript. A
  fresh CLI writes its session only after `init`, so exiting before then leaves nothing to resume. A
  resume whose session store is gone fails with `No conversation found with session ID:` in the result
  errors and stderr, and the query exits.
- Handling: PLAN keeps Mythra ids independent: allocate a UUID per Claude session, store it, and adopt
  the id from `system/init` (it changes after `/clear`). Decide resume from "init was received", not from
  transcript content. If a fresh open finds an existing transcript, retry under a new id. On "No
  conversation found", start a fresh session and tell the user context was lost; never retry the prompt
  silently. Validate any value placed on the command line (CLAUDE-060).
- Proof: replay fixtures for the not-found result and for exit-before-init.
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:8605-8609`, `src/lib/engine/turnRunner.ts:1997-1999`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:500`, `ClaudeAdapter.ts:2382-2389`,
  `ClaudeAdapter.ts:5455-5462`, `ClaudeAdapter.ts:5956-5958`.

### CLAUDE-042 — Resuming an interrupted turn
- Status: unverified
- Seen in: T3 f04f0d90
- Symptom: After an interrupt or crash the transcript ends on aborted rows. An empty resume prompt
  leaves the request ending on the cut reply, which models without prefill reject, and the CLI then turns
  tool search off for the session. A mid-turn steer is stored only as a `queued_command` attachment, so the
  CLI cannot resume at it. If the last request failed, the CLI re-runs it by itself and then runs the resume
  prompt as a second turn.
- Handling: T3 resumes with `resumeSessionAt` = the last message before trailing aborts and queued
  commands, sets `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` and `CLAUDE_CODE_RESUME_REASON=user_resume` unless
  the history ends on a failed request, and uses Claude's own prompt "Continue from where you left off."
  2.0 needs a decision in M3; PLAN forbids silent replay, so this must be a user-chosen action.
- Proof: replay fixture of an interrupted transcript tail.
- Last known versions: SDK 0.3.321.
- Removal condition: n/a until adopted.
- Source: T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:1430`, `ClaudeAdapter.ts:1473-1486`,
  `ClaudeAdapter.ts:1784-1815`.

### CLAUDE-043 — A terminal `claude --resume` can write to our session
- Status: unverified
- Seen in: T3 f04f0d90
- Symptom: If the user resumes the same session in a terminal while Mythra holds it open, both write the
  session file and the live process misses the terminal's messages.
- Handling: T3 compares the transcript tail with the uuids the process emitted and reopens if unseen
  messages appeared. 2.0 should at least detect it (PLAN: one writer per session) and close the session.
- Proof: spike test with a second `claude --resume` on the same id.
- Last known versions: SDK 0.3.321.
- Removal condition: none expected.
- Source: T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:1488-1500`.

### CLAUDE-044 — MCP servers are not connected for a resumed session's first request
- Status: unverified
- Seen in: T3 f04f0d90
- Symptom: A resumed session's first request can go out before its MCP servers connect, and Claude Code
  tells the agent the servers disconnected. The CLI waits up to 30 s per server, and the SDK has no
  control-request deadline.
- Handling: T3 adjusts the environment on resume and allows 90 s for MCP registration and 5 min for boot.
  2.0's `/mcp` server is local and fast, but give `mythra_report` a startup check and fixture it.
- Proof: spike: resume, call `mythra_report` on the first request.
- Last known versions: SDK 0.3.321.
- Removal condition: spike shows it does not happen with an HTTP MCP server.
- Source: T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:470-472`, `ClaudeAdapter.ts:2528-2536`.

---

## Usage limits

### CLAUDE-045 — Rate-limit telemetry: grace, rejection and paid overage
- Status: active
- Seen in: 1.x, CLI 2.1.288 inspected
- Symptom: `rate_limit_event.rate_limit_info` carries `status` (`allowed`, `allowed_warning`,
  `rejected`), `rateLimitType` (`five_hour`, weekly, `seven_day_overage_included`…), `resetsAt` (epoch
  seconds), `rateLimitGraceActive`, `overageStatus`, `isUsingOverage`, `overageInUse`. The grace flag can
  stay true after exhaustion. `overageStatus` describes availability, not spending. The CLI throttles
  unchanged events but repeats an undeclared `api_error_params.rate_limit_info` on each blocked assistant
  response. Most `allowed` events omit utilization; when present it is 0–1, not a percentage.
- Handling: `rejected` means no continuation regardless of the grace flag. Paid usage only when
  `overageInUse` is true, or `isUsingOverage` outside an included bucket. Grace notices are turn-scoped,
  expire at `resetsAt`, and are cleared by a terminal event or a **different** turn's `system/init` (a
  repeated init inside one turn does not clear it). Never restore a live notice from history. Name the
  five-hour limit only when `rateLimitType == "five_hour"`.
- Proof: unit tests on recorded events (1x has them in `claudeContinuation` tests); in 2.0 the plan
  window it carries is read from `fixtures/claude/stream.jsonl` in
  `packages/provider-claude/src/limits.test.ts` (utilization 0.77 → 77%).
- Last known versions: CLI 2.1.346.
- Removal condition: none expected.
- Source: 1x `src/lib/claudeContinuation.ts:19-50`, `src/lib/claude.ts:65-70`,
  `docs/claude-wrap-up-allowance.md`; T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:5476-5491`.

### CLAUDE-046 — `assistant.error: "rate_limit"` is a diagnostic, not a boundary
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: At the limit the CLI emits an assistant message with `error: "rate_limit"` and the provider's
  reset text, and may hold the turn until reset. Treating it as the end, or retrying, is wrong.
- Handling: Show a warning with Claude's original text and the allowance explanation; clear any grace
  notice; do not kill the process or end the run. Never re-prompt, inject headers, force resets or enable
  paid credits to get past a limit.
- Proof: replay fixture of a blocked assistant then a result.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src/lib/claudeEvents.ts:1473-1487`, `src/lib/claudeUsageLimit.ts:1-4`,
  `docs/claude-wrap-up-allowance.md` ("If work stops at the limit"); T3 `docs/user/providers-claude.md`
  ("Usage limits").

### CLAUDE-047 — The wrap-up allowance may target SDK mode differently
- Status: unverified
- Seen in: 1.x, CLI 2.1.288 inspected (2026-10-05)
- Symptom: Remote feature evaluation includes an `entrypoint` attribute: interactive is `cli`, print mode
  `sdk-cli`, 1.x identified as `sdk-ts`. Anthropic can target the allowance per mode; nothing confirms it is
  granted to SDK sessions. Needs CLI 2.1.277+.
- Handling: Do not disguise SDK mode as interactive or force flags. Show a non-blocking warning below
  2.1.277. Do not claim the allowance is verified end-to-end. Do not exhaust a quota to test it.
- Proof: none (cannot be tested safely); rely on live events.
- Last known versions: CLI 2.1.288.
- Removal condition: Anthropic confirms SDK eligibility either way.
- Source: 1x `docs/claude-wrap-up-allowance.md` ("SDK availability is not yet confirmed"),
  `src-tauri/src/lib.rs:6142-6160`.

### CLAUDE-048 — Reading subscription quota
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90; CLI 2.1.346 with SDK 0.3.353 (recorded 2026-12-20)
- Symptom: There is no stable quota API. The SDK's
  `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` answers with `rate_limits_available`
  and `rate_limits` (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, each null or
  `{utilization 0-100, resets_at ISO}`, plus `model_scoped[]` per-model weekly windows and paid
  `extra_usage`). Without `skipBehaviors` it scans every local transcript of the last week, which
  outlasts any deadline. On Windows an uncached DNS lookup of `api.anthropic.com` took about 11 s.
  API-key sessions get `rate_limits_available: false`. 1.x parsed `-p /usage` text instead.
- Handling: `limits.read` runs the passive probe (CLAUDE-063, no model request) and asks
  `usage_EXPERIMENTAL…({ skipBehaviors: true })` with its own 15 s bound, only under subscription
  billing and after the running process confirms a subscription login. A missing method, a failure
  or a timeout reads as "not reported", never as a value. `model_scoped` rows become `weekly <name>`
  windows; overage and `extra_usage` are paid credit, not plan windows, and are left out. No
  `/usage` text fallback. The engine reads at most once a minute per sign-in (`plan-limits.ts`,
  M3.37: on start, when Usage or Settings opens, after a turn, on a switch back to the sign-in, and
  30 s after a reported reset), keeps the last answer in its store, and relies on
  `rate_limit_event` pushes between.
- Proof: `packages/provider-claude/src/limits.test.ts` on a scrubbed recording
  (`fixtures/claude/usage-read.json`).
- Last known versions: CLI 2.1.346; SDK 0.3.353.
- Removal condition: a stable SDK usage API (then switch to it).
- Source: 1x `src-tauri/src/lib.rs:6689-6797`, `lib.rs:6846-6930`;
  T3 `provider/ClaudeProvider.ts:634-668`, `orchestration-v2/Adapters/ClaudeAdapter.ts:5600-5610`.

---

## MCP, settings and models

### CLAUDE-049 — Pass MCP config without leaking secrets on argv
- Status: active (verified on CLI 2.1.346: servers and headers travel in the initialize request over stdin, never on argv)
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: An inline `--mcp-config '{…}'` puts server definitions and tokens in the process's argv, which
  every local process can read, and adds to the Windows command-line length. Without strict mode the CLI
  also loads the user's and project's MCP servers. A `managed-mcp.json` (Windows
  `C:\Program Files\ClaudeCode\managed-mcp.json`) excludes other MCP config and **forbids**
  `--strict-mcp-config`, so passing the flag breaks startup there.
- Handling: 1.x wrote each MCP config to a private per-process file and passed paths, with
  `--strict-mcp-config`. Check in M0.10 how the SDK transmits `mcpServers` (argv or initialize); if argv,
  keep `/mcp` credentials as short-lived per-run tokens so a leak is harmless. Omit strict mode when
  `managed-mcp.json` exists. Read-only threads start without third-party MCP servers.
- Proof: spike: inspect the spawned command line for MCP config.
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: spike shows the SDK keeps MCP config off argv.
- Source: 1x `src-tauri/src/lib.rs:8305-8312`, `lib.rs:8621-8643`; T3 `provider/Drivers/ClaudeHome.ts:98-110`,
  `provider/ClaudeProvider.ts:287-289`.

### CLAUDE-050 — Models come from the control protocol, not a subcommand
- Status: obsolete-with-sdk
- Seen in: 1.x 1.37.3
- Symptom: The CLI has no `models` command. 1.x spawned a process with `--model default` (Haiku can be
  disabled by an organization) and sent a `list_models` control request. Old CLIs answer with an error. The
  catalog depends on the account and policy, so it must be read from a billing-confirmed process. Rows can
  be disabled (plan or policy) or carry an "update required" sentinel naming a minimum version.
- Handling: Use the SDK's `supportedModels()` / `initializationResult().models` (PLAN §2) after
  CLAUDE-002's check. Keep the UI rules: hide the floating "Default" row, keep only the newest entry per
  family, show disabled rows with their reason, and compare saved ids to catalog rows with separators as
  word boundaries (`claude-fable-5[1m]` vs "Fable 5.1").
- Proof: unit tests on a recorded catalog.
- Last known versions: CLI 2.1.331.
- Removal condition: delete the spawn path after M0.10.
- Source: 1x `src-tauri/src/lib.rs:6932-7037`, `src/lib/claude.ts:91-241`.

### CLAUDE-051 — Effort and compaction settings precedence
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: Effort names differ between UI and CLI. Compaction environment variables
  (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`, `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, `DISABLE_COMPACT`,
  `DISABLE_AUTO_COMPACT`) outrank the `autoCompactWindow` setting. The window must be 100k–1M and is capped
  at the model's context; below that, Claude compacts about 33,000 tokens short of it (2.1.305). Per-model
  windows need exact model keys; parent and child on the same model share one window. Clearing effort
  needs a new process to reload defaults (T3). `maxEffortLevel` in settings clamps higher efforts.
- Handling: Map `extra→xhigh`, `ultra→max`, unknown → `medium`. Remove the compaction env vars and pass
  `{autoCompactEnabled:true, autoCompactWindow | modelSettings:{<model>:{autoCompactWindow}}}` in SDK
  settings. Refuse separate parent/child windows on the same model. Explicit compaction needs 2.1.288.
- Proof: unit tests of the settings builder.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:7686-7693`, `lib.rs:7891-7962`; T3
  `orchestration-v2/Adapters/ClaudeAdapter.ts:361-364`, `ClaudeAdapter.ts:2509-2518`,
  `ClaudeAdapter.ts:2802-2808`, `provider/ClaudeProvider.ts:325`.

### CLAUDE-052 — Trust the running process's version, not the file on disk
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: The native installer and npm retarget the `claude` link in place, so the same path is a
  different binary after an update, possibly mid-probe. A capability probed from disk can be attributed to
  a replaced binary. `--version` prints `X.Y.Z (Claude Code)`; banner text is not a version.
- Handling: Gate features on `system/init.claude_code_version` from the process actually running.
  Cache disk probes by file identity (path, canonical target, size/mtime, volume serial + file index on
  Windows) and discard a probe if the identity changed during it. Unknown versions retry after 30 s and
  fail closed. T3 compares the realpath at start and now to tell the user a live session runs an old
  version.
- Proof: unit tests of version parsing and the gate table (CLAUDE-053).
- Last known versions: CLI 2.1.331.
- Removal condition: never.
- Source: 1x `src-tauri/src/lib.rs:1660-1697`, `lib.rs:4777-4810`, `lib.rs:6174-6214` (`executable_identity`),
  `lib.rs:8987-9000`; T3 `provider/Drivers/ClaudeExecutable.ts:113-144`.

### CLAUDE-053 — Known version floors
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: Features silently misbehave on older CLIs.
- Handling: Keep one gate table, checked against the running process (CLAUDE-052):
  | Version | Feature |
  | --- | --- |
  | 2.1.63 | `Task` renamed `Agent` |
  | 2.1.77 | `account.apiProvider` reported |
  | 2.1.257 | `--system-prompt-snapshot`, `get_context_usage` with `detail:"summary"` (older CLIs ignore `detail` and count via the API), SDK 0.3.257 |
  | 2.1.267 | native sub-agents keep parent permissions |
  | 2.1.277 | wrap-up allowance |
  | 2.1.280 | resumed sessions restore the model ledger |
  | 2.1.288 | per-model compaction, `rateLimitGraceActive` |
  | 2.1.293 | Haiku 5.5 |
  | 2.1.300 | `auth status` stops reporting Console logins as `claude.ai` |
  | 2.1.312 | verified background-task metadata |
  | 2.1.322 | `--thinking-display` (oldest verified) |
  Pick 2.0's minimum supported CLI in M0.10 and delete gates below it.
- Proof: unit test of the table.
- Last known versions: CLI 2.1.331.
- Removal condition: rows go when the minimum passes them.
- Source: 1x `src-tauri/src/lib.rs:6095-6160`, `lib.rs:2353-2357`, `lib.rs:6657-6659`, `lib.rs:8990-8998`,
  `lib.rs:7712-7726`; T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:5514-5518`.

### CLAUDE-054 — Context usage reads
- Status: unverified
- Seen in: 1.x 1.37.3
- Symptom: `get_context_usage` with `detail: "summary"` needs 2.1.257; older CLIs ignore `detail` and
  make a token-count API request. On Windows, 1.x could not cancel a pipe write, so an optional read could
  leave a partial frame in stdin; it disabled live reads there.
- Handling: Use the SDK's context-usage call if present (M0.10), only on a running session, at most one at
  a time, with a 2 s timeout, falling back to the last snapshot. The Windows partial-frame issue should not
  exist in Node, so confirm and drop it.
- Proof: spike call on Windows.
- Last known versions: CLI 2.1.331.
- Removal condition: spike confirms.
- Source: 1x `src-tauri/src/lib.rs:1974-2036`, `lib.rs:9666-9729`.

---

## Windows, launch and environment

### CLAUDE-055 — Finding `claude` on Windows
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: A GUI app launched from Explorer gets a stale or minimal PATH. `where.exe` can stall for seconds
  even when the native install works. Install locations vary: native installer, npm, WinGet, pnpm, bun,
  volta.
- Handling: Order: explicit override (1.x `MYTHRA_CODE_CLAUDE_PATH`) → `~/.local/bin/claude(.exe)`
  (native installer, auto-updating) → `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`
  and its `claude-code-win32-x64`/`-arm64` platform packages → `where.exe` (3 s timeout) →
  `~/.npm-global/bin`, `~/.bun/bin`, `~/.volta/bin`. Validate each candidate by running `--version`, and
  validate the fixed candidates before calling `where.exe`. `where.exe` honours app execution aliases that a
  bare `PATH\claude.exe` check misses. Label the source (Native installer, npm, WinGet, Homebrew, Custom)
  for Settings. On macOS also try `/opt/homebrew/bin`, `/usr/local/bin` and a login shell
  (`$SHELL -lc 'command -v claude'`, with a timeout).
- Proof: Windows launch fixture with a stripped PATH and a native-installer layout.
- Last known versions: CLI 2.1.331.
- Removal condition: never.
- Source: 1x `src-tauri/src/lib.rs:5910-5989`, `lib.rs:4392-4421`, `lib.rs:4464-4521`, `lib.rs:5192-5236`.

### CLAUDE-056 — The SDK cannot launch `.cmd`/`.ps1` shims or bare names on Windows
- Status: active
- Seen in: T3 f04f0d90
- Symptom: On Windows the SDK skips the shell and PATH/PATHEXT lookup, so a bare `claude` or an npm/pnpm/
  WinGet `.cmd` shim fails to spawn (Node 20.12+ cannot spawn launcher scripts without a shell). Running
  shims through `cmd.exe` would also expose prompt text to cmd parsing.
- Handling: Always pass an absolute `pathToClaudeCodeExecutable` to a real `claude.exe` (or `cli.js`, which
  the SDK runs through node). Resolve shims: pnpm launchers (`@"%~dp0\…\claude.exe" %*`), npm node shims
  (`"%_prog%" "%dp0%\…\cli.js" %*`), npm stock layout next to the shim, and WinGet
  `Links\claude.cmd` → `..\Packages\Anthropic.ClaudeCode_…\claude.exe`.
- Proof: unit tests on recorded shim files (T3 has `ClaudeExecutable.test.ts`); Windows launch fixture.
- Last known versions: SDK 0.3.321.
- Removal condition: if the SDK resolves shims itself.
- Source: T3 `provider/Drivers/ClaudeExecutable.ts:10-110`.

### CLAUDE-057 — Windows command-line length limit
- Status: obsolete-with-sdk
- Seen in: 1.x 1.37.3
- Symptom: Windows caps a process command line at 32,767 UTF-16 units. A long CLAUDE.md passed with
  `--append-system-prompt` overflowed it and the turn failed to start.
- Handling: 1.x kept inline prompts under 24 KiB (counting quotes and backslashes doubled) and otherwise
  used `--append-system-prompt-file` with a private per-process file. The SDK sends `systemPrompt.append`
  in the initialize request, not argv (T3 evidence), so the prompt no longer counts. Other argv (paths,
  tool lists, `--add-dir`, possibly MCP config: CLAUDE-049) still does; keep a length assertion in the
  Windows launch fixture.
- Proof: Windows launch fixture with a 100 KB append prompt.
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: delete after M0.10 confirms.
- Source: 1x `src-tauri/src/lib.rs:6343-6376`, `lib.rs:8591-8604`;
  T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:2740-2747`.

### CLAUDE-058 — Tools started by Claude need a usable PATH
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: Claude itself is launched by absolute path, but its Bash/PowerShell tools and their
  children are not. Explorer-launched apps often lack Git and npm in PATH; macOS GUI apps do not inherit
  the shell PATH, so Homebrew Git LFS filters disappear.
- Handling: Give the child the inherited PATH plus Git for Windows' standard per-machine and per-user
  folders (`ProgramFiles`, `ProgramFiles(x86)`, `LOCALAPPDATA`, `APPDATA`, home) on Windows, and
  `~/.local/bin`, `~/.cargo/bin`, Homebrew, MacPorts and system dirs on macOS. Keep every inherited
  entry. The engine runs detached from the window (PLAN §2), so compute this once per engine start.
- Proof: Windows launch fixture: PATH without Git; Claude runs `git --version` successfully.
- Last known versions: CLI 2.1.331.
- Removal condition: never.
- Source: 1x `src-tauri/src/lib.rs:6056-6062` (end of `configure_claude_subscription`),
  `src-tauri/src/project_git.rs:163-230`.

### CLAUDE-059 — Windows process launch flags
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: (1) Without `CREATE_NO_WINDOW` every console child of a GUI app may flash a console window.
  (2) Windows searches the current directory before PATH, so a project-local `git.exe` or language server
  binary can shadow the real one. (3) `CreateProcess` runs on the calling thread and can block it. (4)
  Environment names are case-insensitive, and Node's Windows spawn keeps the first case-insensitive match
  in sorted key order, so `Claude_Code_Enable_Cfc` and `CLAUDE_CODE_ENABLE_CFC` can both exist.
- Handling: Spawn with `windowsHide`/`CREATE_NO_WINDOW` (except the login console, CLAUDE-009); set
  `NoDefaultCurrentDirectoryInExePath=1` in the child env; spawn off the engine's event-loop thread (T3
  uses a worker); normalize env keys case-insensitively before adding ours.
- Proof: Windows launch fixture (spaces and Unicode in the project path, a decoy `git.exe` in the cwd).
- Last known versions: CLI 2.1.331; SDK 0.3.321.
- Removal condition: never.
- Source: 1x `src-tauri/src/process_launch.rs:6-27`, `src-tauri/src/lib.rs:8537-8541`;
  T3 `provider/ClaudeProvider.ts:254-260`, `orchestration-v2/Adapters/ClaudeAdapter.ts:1902`,
  `ClaudeAdapter.ts:6667-6668`.

### CLAUDE-060 — Values that look like flags
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: A model id or session id starting with `-` is parsed as an option by the CLI.
- Handling: Reject empty values and values starting with `-` for anything Mythra puts on argv (model,
  session id, paths), even through the SDK, which still builds argv.
- Proof: unit test.
- Last known versions: CLI 2.1.331.
- Removal condition: never.
- Source: 1x `src-tauri/src/lib.rs:7704-7712`, `lib.rs:8227-8228`.

### CLAUDE-061 — An outdated CLI exits on an unknown option before reading input
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: An old CLI given a newer flag exits immediately with `error: unknown option` on stderr, before
  it reads even the initialize request. The user sees "Claude stopped".
- Handling: Keep a bounded stderr tail (1.x 16 KiB; the SDK keeps 2 KB). If the process exits before init
  and stderr contains `error: unknown option`, say "Claude Code is out of date, update it". Other early
  exits are not attributed to the version. Give the stderr reader about 500 ms after exit to catch the last
  line (Node can report exit before reading stderr).
- Proof: subprocess fake that prints the unknown-option error and exits 1.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:2335` (`ClaudeStartRefusal::message`), `lib.rs:2438-2440`,
  `lib.rs:2796`; T3 `orchestration-v2/Adapters/ClaudeAdapter.ts:1864`, `ClaudeAdapter.ts:486-487`.

### CLAUDE-062 — `CLAUDE_CODE_ENTRYPOINT` is read from the process env
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: The CLI reads its entrypoint from the process environment, not from settings `env`. It affects
  feature targeting (CLAUDE-047) and telemetry. 1.x set `sdk-ts`; T3 sets `t3-code` unless the user's
  settings name one.
- Handling: Leave the SDK's own value unless M0.10 shows a reason to set it; never pretend to be `cli`.
- Proof: spike: read the entrypoint the SDK sets.
- Last known versions: CLI 2.1.331.
- Removal condition: n/a.
- Source: 1x `src-tauri/src/lib.rs:8545`, `lib.rs:7387`; T3 `provider/Drivers/ClaudeHome.ts:70-96`.

### CLAUDE-063 — Probes must not send a model request or start side effects
- Status: active
- Seen in: 1.x 1.37.3; T3 f04f0d90
- Symptom: Health and catalog probes that start a real turn cost money. Probes that load settings run
  `SessionStart` hooks on every refresh. With gateway model discovery on, the probe process outlives
  init while it refreshes its model cache. On Windows, IDE auto-connect spawns a `tasklist | findstr` tree
  each time. Bedrock init and Windows native startup can exceed 20 s.
- Handling: Probe with a never-yielding prompt iterable (initialize only), `persistSession: false`,
  `allowedTools: []`, `mcpServers: {}`, hooks disabled, `CLAUDE_CODE_AUTO_CONNECT_IDE=0`,
  `CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1`, `FORCE_CODE_TERMINAL` unset, 25 s timeout, then abort. Read
  account, models and commands from the init result. 1.x used `--no-session-persistence` for helper
  processes.
- Proof: spike probe on the PC; assert no request is billed (usage unchanged) and no session file is
  written.
- Last known versions: SDK 0.3.321.
- Removal condition: n/a.
- Source: T3 `provider/ClaudeProvider.ts:230-300`, `ClaudeProvider.ts:478-482`, `ClaudeProvider.ts:547-560`;
  1x `src-tauri/src/lib.rs:6932-6960`.

### CLAUDE-064 — Attachments
- Status: active (images; other files aren't attachments in 2.0)
- Seen in: 1.x 1.37.3; the Agent SDK's `SDKUserMessage` (Messages API content blocks)
- Symptom: Images must be base64 content blocks with a supported media type; non-image files are not
  content. A file outside the project is unreadable unless its folder is granted. Granting a file's parent
  can hand over `/`, a drive root, or a top-level system folder.
- Handling: Only images are attachments. The engine checks each one's bytes (PNG, JPEG, GIF or WebP;
  never SVG) when it's uploaded and again when it reads it for the send, before `writeBegin`, so a
  missing or bad file fails as **never sent**. The adapter writes the user message's `content` as
  `{type:"image", source:{type:"base64", media_type, data}}` blocks followed by one text block
  (`content.ts` `userContent`); a steer carries them the same way. A slash command can't carry
  images, nor quoted passages (protocol.md §5.5c), and is refused before writing (`refuseWithCommand`). Other files (1.x's "Attached file available at" text plus
  `additionalDirectories`) aren't offered.
- Proof: "sends attached images as base64 blocks before the text, and refuses them on a slash
  command" in `packages/provider-claude/src/images.test.ts` (the real SDK and the fake CLI, which
  answers with the blocks it read off stdin).
- Last known versions: CLI 2.1.346 (fake CLI in its wire shapes); not yet recorded live.
- Removal condition: none expected.
- Source: 1x `src-tauri/src/lib.rs:7376-7392`, `lib.rs:7579-7601`, `lib.rs:7603-7637`, `lib.rs:8313-8336`;
  `packages/provider-claude/src/content.ts`.

---

## Smaller items

### CLAUDE-065 — Tool-description length limit
- Status: active
- Seen in: 1.x 1.37.3
- Symptom: Claude Code truncates MCP tool descriptions at 4,096 UTF-16 units by default (emoji count
  double).
- Handling: Keep `mythra_report`'s and any future tool's description under a 3,800-unit budget, counted
  in UTF-16 units.
- Proof: unit test on the tool definitions.
- Last known versions: CLI 2.1.331.
- Removal condition: none expected.
- Source: 1x `docs/managed-subagent-conversations.md:143-146`.

### CLAUDE-066 — Plugins and language servers are fixed at process start
- Status: deferred (M1.4: session bindings in the engine)
- Seen in: 1.x 1.37.3
- Symptom: A running process keeps the plugins, language servers, skills and MCP servers it started with.
  Changing them in Settings has no effect on open sessions.
- Handling: Include them in the session's binding (PLAN: a session stays open only while its bindings
  stay valid) and close idle sessions when they change. 1.x hashed every launch input into a key: binary
  identity, home, cwd and canonical project dir, model, effort, permission, interactivity, system prompt,
  compaction, thinking display, delegation settings, plugin dirs and their identity, MCP config, billing,
  key, and the exact `--add-dir` set.
- Proof: unit test: changing any bound input marks the session stale.
- Last known versions: n/a.
- Removal condition: never.
- Source: 1x `src-tauri/src/claude_warm.rs:6-14`, `src-tauri/src/lib.rs:8338-8381`, `lib.rs:8128-8150`
  (`language_tools_*` retire warm processes).

### CLAUDE-067 — Prompt cache TTL drives idle compaction
- Status: unverified
- Seen in: T3 f04f0d90
- Symptom: Claude's prompt cache expires after about an hour on subscriptions and 5 minutes on API,
  Bedrock and Vertex. Resuming a large idle thread after that re-reads everything uncached. Background
  compaction counts toward usage even if unused. Delegated child sessions get the main-conversation TTL
  unless `subagentPromptCacheTtl` is set.
- Handling: Not in 2.0 scope; note for the Usage panel's estimates (cache writes split 5m/1h bill at
  different rates).
- Proof: n/a.
- Last known versions: SDK 0.3.321.
- Removal condition: n/a.
- Source: T3 `docs/user/providers-claude.md` ("Compact long conversations"),
  `orchestration-v2/Adapters/ClaudeAdapter.ts:350-360`, `ClaudeAdapter.ts:2530-2534`;
  1x `src/lib/claudeEvents.ts:323`.

### CLAUDE-068 — Event replay after a client reconnect
- Status: deferred (M1.5 and M1.7: the engine owns and persists the stream)
- Seen in: 1.x 1.37.3
- Symptom: In 1.x the webview could reload while Claude kept running, and everything emitted meanwhile
  was lost, including the terminal result. Recovery needed a per-thread ring with an epoch and a gap-free
  sequence, and a 45 s quiet-turn check.
- Handling: In 2.0 the engine owns the stream and writes it to SQLite before publishing (PLAN §2), so the
  ring is gone; keep the rules that survive: positions are only comparable within one native history, a
  replay never re-sends a prompt or re-answers an approval, and a newer turn's evidence cancels an older
  pending decision.
- Proof: the continuity test.
- Last known versions: n/a.
- Removal condition: n/a.
- Source: 1x `src-tauri/src/provider_journal.rs:1-50`, `docs/features/provider-recovery.md`.

## Instruction files

### CLAUDE-069 — Claude Code reads CLAUDE.md, never AGENTS.md, but expands `@path` imports
- Status: unverified (Claude Code's memory docs; not yet checked on CLI 2.1.346 through the SDK)
- Seen in: Claude Code docs ("CLAUDE.md imports"); this repo's own `CLAUDE.md`, which is `@AGENTS.md`
- Symptom: A project with only AGENTS.md gives Claude no project instructions. CLAUDE.md can pull other
  files in with `@relative/path` (resolved from the importing file's folder, `~/` from home); imports
  inside code spans and fenced blocks don't count.
- Handling: `@mythra/project-config` links the two files by making CLAUDE.md the one line `@AGENTS.md`
  (Claude-only text may follow it), and the instructions view marks AGENTS.md `imported` for Claude only
  when a CLAUDE.md really imports it.
- Proof: `packages/project-config/src/files.test.ts` ("shows AGENTS.md as imported"); still needed: a
  live check that asks the model to quote a marker line that exists only in the imported AGENTS.md.
- Last known versions: n/a (docs only).
- Removal condition: Claude Code reads AGENTS.md natively; then the view marks it `startup` and linking
  becomes optional.
- Source: `packages/project-config/src/sync.ts`; Claude Code docs, "Manage Claude's memory".

### CLAUDE-070 — CLAUDE.md files below the working folder load only on demand
- Status: unverified (Claude Code's memory docs; not yet checked through the SDK)
- Seen in: Claude Code docs
- Symptom: At startup Claude loads CLAUDE.md (and `.claude/CLAUDE.md`, `CLAUDE.local.md`) from the repo
  root down to the working folder. A CLAUDE.md in a subfolder below it is read only when Claude reads
  files in that subfolder, so it is absent from the first turn.
- Handling: The instructions view marks nested CLAUDE.md files `onDemand`, not `startup`.
- Proof: still needed: a live session at the root that first answers without the nested file's marker,
  then quotes it after reading a file in that folder.
- Last known versions: n/a (docs only).
- Removal condition: Claude Code changes when it loads nested files.
- Source: `packages/project-config/src/instructions.ts`; Claude Code docs, "Manage Claude's memory".

### CLAUDE-071 — Pictures reach Mythra only inside tool results
- Status: unverified (Anthropic content-block shapes; not yet recorded through the SDK on 2.1.346)
- Seen in: the Messages API content blocks the CLI relays in its `user` frames
- Symptom: Claude Code has no image event. A picture the agent looks at (Read of a PNG, a browser
  MCP tool's screenshot) arrives only as `{type:"image", source:{type:"base64", media_type, data}}`
  blocks in a `tool_result`'s `content` array, next to text blocks. A native sub-agent's tool
  results carry `parent_tool_use_id` and come through the same stream.
- Handling: `ItemMapper.toolResults` turns each base64 image block of a root tool result that didn't
  fail into an `image` event (`<tool_use_id>:image:<index>`; source `screenshot` when the tool's
  name contains "screenshot", otherwise `toolResult`; the tool row's title as alt text). A native
  child's images stay out of the root timeline, like its words (CLAUDE-036); Mythra's own
  `mcp__mythra__*` tools are skipped. The engine sniffs the bytes and ignores `media_type`.
- Proof: "maps images in a root tool result to image events, never a native child's" in
  `packages/provider-claude/src/parser.test.ts` (synthetic frames in the recorded wire shapes);
  still needed: a recorded turn that reads a PNG.
- Last known versions: n/a (not yet recorded).
- Removal condition: Claude Code emits images as events of their own.
- Source: `packages/provider-claude/src/items.ts` (`#images`); decisions/0007.

### CLAUDE-072 — A command's output arrives only whole, in its tool result
- Status: unverified (wire shape modelled on the recorded `tool_result` and `tool_use_result`
  frames; no recorded Bash run yet)
- Seen in: the CLI's `user` frames (`approval.jsonl` shows the shape for Write)
- Symptom: Claude Code streams nothing while a Bash or PowerShell call runs. The output reaches the
  SDK once the command ended, as the `tool_result`'s `content` (a string, or text blocks), with
  `is_error: true` and an `Exit code N` first line when it failed; `tool_use_result` holds
  `stdout`/`stderr` beside it. Without handling, an agent's command row has no output to show.
- Handling: `ItemMapper.toolResults` emits the result text of a command tool (one whose input has a
  `command`) as one `tool.updated` `output` just before its `tool.completed`. A result that came
  back while we were stopping is our own refusal text, so it is skipped; other tools (Read, Write)
  never get output. The engine turns it into a `tool` output linked from the row (the same path as
  Codex's streamed deltas).
- Proof: "streams each command's result text as its output (CLAUDE-072)" in
  `packages/provider-claude/src/command-output.test.ts` (the real SDK against the fake CLI playing
  the `commandOutput` scenario); still needed: a recorded turn that runs a command.
- Last known versions: n/a (not yet recorded).
- Removal condition: Claude Code streams command output as events of its own.
- Source: `packages/provider-claude/src/items.ts` (`toolResults`).

### CLAUDE-073 — `rate_limit_info.unifiedWindows`: every window the event knows, undeclared
- Status: active
- Seen in: CLI 2.1.346 (all three recorded fixtures)
- Symptom: Besides the declared `rateLimitType`/`utilization`/`resetsAt` for one window, the CLI
  sends `unifiedWindows: { seven_day: { utilization, resetsAt, status, surpassedThreshold } }`,
  keyed by the same window names, with utilization 0-1. The SDK's `SDKRateLimitInfo` doesn't
  declare it.
- Handling: `rateLimitReport` reads `unifiedWindows` first, then the declared window, one entry per
  window, as an update the engine merges (it never clears windows the event leaves out).
- Proof: "hears rate_limit_event in a recorded turn" in `packages/provider-claude/src/limits.test.ts`.
- Last known versions: CLI 2.1.346; SDK 0.3.353.
- Removal condition: the SDK declares the field or drops it (the declared fields still work alone).
- Source: `packages/provider-claude/src/limits.ts` (`rateLimitReport`).

### CLAUDE-074 — Every SDK session is saved to the user's Claude Code history unless told not to
- Status: active
- Seen in: the installed Alpha 1 beta (2026-12-20), CLI 2.1.346 / SDK 0.3.353: each generated title
  left a project folder such as `~/.claude/projects/C--Users-puzzl--mythra-code-beta-titles-thr-…`,
  so throwaway calls filled the user's own Claude Code history and resume list.
- Symptom: `query()` persists a transcript for every session by default (`persistSession` defaults
  to true), keyed by its working folder, including one-off, tool-less calls nobody will resume.
- Handling: the engine opens one-off sessions (generated titles, the Find run command's turn) with
  `ephemeral: true`, and `buildSessionOptions` maps that to `persistSession: false`. A thread's
  session keeps the default, because resume reads its transcript. The probe already passed it.
- Residue: even with `persistSession: false`, the CLI still creates an empty
  `~/.claude/projects/<folder>/memory/` folder for the working folder (seen by M3.29's recording,
  2026-12-20). Harmless and empty; not handled.
- Proof: "keeps no history of a one-off session, but a thread's session persists (CLAUDE-074)" in
  `packages/provider-claude/src/setup.test.ts`; "replace the first-message title once the first
  turn is accepted" in `apps/engine/src/features/titles.test.ts` checks the title opens ephemeral.
- Last known versions: CLI 2.1.346; SDK 0.3.353.
- Removal condition: none while the SDK's default persists sessions; the option is the supported way.
- Source: `packages/provider-claude/src/options.ts` (`buildSessionOptions`).

### CLAUDE-075 — Claude Code reads a file mentioned as `@path` into the turn, unless the message is composed
- Status: active
- Seen in: a recording and a probe on the PC (2026-12-20), CLI 2.1.346 / SDK 0.3.353, Haiku,
  Windows 11.
- Symptom: A message sent through the SDK with `@marker.txt` and `@"notes dir/second file.md"` in
  its text was answered from both files' contents, with no tool call. The CLI reads each mentioned
  file into the conversation itself, relative to the session's working folder, and a path in quotes
  may contain spaces. The model sees the contents as earlier Read results ("already visible in the
  earlier Read results", in its own thinking). The stream shows no frame for it, only the answer.
  The same happened when the message also carried an image (CLAUDE-064). `client_composed: true`
  turns the reading off along with slash-command dispatch (sdk.d.ts: "no `@path` file-mention
  expansion"), and Mythra sets it on a message that starts with a path (CLAUDE-013).
- Handling: a mention is `@path`, or `@"path"` when the path has whitespace, in the message text:
  `/`-separated and relative to the folder the thread works in, which is the form Claude Code reads.
  The adapter sends the text as typed. It marks a message composed only when it starts with a path,
  so in that message mentions stay plain text and the model opens the files with its tools if it
  needs them. A message with quoted passages (protocol.md §5.5c) is composed too, unless the user's own
  text has a mention: an `@path` the agent wrote must not be read in. The message box's `@` picker (M3.29) lists files through `files.search` (GIT-025).
  Not checked: a steer, a message sent while a turn runs.
- Proof: `packages/provider-claude/fixtures/claude/mention.jsonl`, recorded with
  `MYTHRA_RECORD=1 node packages/provider-claude/src/live/record.ts mention`. Two files, one of them
  in a folder with a space, are answered from their contents with no tool. `mentions.test.ts` checks
  the recording, and checks that the adapter sends a message with mentions as typed and not composed:
  the fake CLI reports the flag. It checks a message with quoted passages, with and without a mention of
  the user's own, the same way. The image case was a probe and isn't committed.
- Last known versions: CLI 2.1.346; SDK 0.3.353.
- Removal condition: none while mentions are how a message points Claude at a file. If the CLI stops
  reading them in (re-record `mention`), the model still has the paths and reads the files itself.
- Source: `packages/provider-claude/src/session.ts` (`#write`), `docs/spec/protocol.md` (file
  mentions).

## API-key billing

### CLAUDE-076 — A key in `ANTHROPIC_API_KEY` beats the stored sign-in, and the account says so
- Status: active
- Seen in: a spike on the PC (2026-12-21), CLI 2.1.346 / SDK 0.3.353, Windows 11, logged in to a
  Claude subscription, with a fake key. A proxy refused every outside connection and
  `ANTHROPIC_BASE_URL` sent the turns to a local stand-in for the Messages API, so no request left
  the machine and no key was billed.
- Symptom: With `ANTHROPIC_API_KEY` set, Claude Code uses the key although the user is signed in to
  claude.ai. It needs no `--bare`, no `apiKeyHelper` and no approval of the key (`~/.claude.json`
  wasn't written). The `initialize` account then reads `apiKeySource: "ANTHROPIC_API_KEY"`,
  `tokenSource: "claude.ai"`, `apiProvider: "firstParty"`, with no email, organization or
  `subscriptionType`. Requests carry the key as `x-api-key` and no `authorization` header. The model
  list shrinks to the five aliases (`default`, `opus`, `fable`, `sonnet`, `haiku`), against 13
  entries on the subscription.
- Handling: Only under API-key billing (decisions/0011), the adapter reads the key the user saved
  in Settings (its own keychain entry, `claude-api-key`) at each detection and each start, and sets
  it as `ANTHROPIC_API_KEY` after the env is scrubbed (CLAUDE-001). A key in the environment Mythra
  inherits is never used, under either billing. Nothing else is set: `--bare` would also drop
  CLAUDE.md, hooks and plugins. CLAUDE-002's check reads the account: under API key it admits only
  `apiKeySource: "ANTHROPIC_API_KEY"`, and a sign-in that would pay instead is refused as
  `keyNotUsed` before anything is sent. No key saved: "needs your key", and nothing starts. The auth
  fingerprint is a hash of the key, never the key. Detection first checks the key with one free
  `GET /v1/models?limit=1`; a 401 or 403 shows the key as rejected (`apiKey.rejected`). Plan limits
  aren't read on the key. With only aliases to pick from, usage is recorded by alias, so the pricing
  table maps each alias to the model it resolves to (`aliases`), or cost estimates and spending
  limits would miss it. When the CLI moves an alias, both rows keep it and the new one is dated.
- Proof: `packages/provider-claude/fixtures/claude/api-key-billing.json` is the spike's scrubbed
  record; the fake CLI answers with its `probe.apiKey.account` when it is given a key.
  `api-key.test.ts` checks that an ambient key is dropped under both billings, that the sign-in path
  passes no key and checks none, that API key with no key saved refuses without starting a process
  (no fallback), that a dropped key is refused before any user message, and that a refused key
  shows as rejected, the key sent only as `x-api-key`. `billing.test.ts` has the account rows, and
  `packages/usage/src/pricing.test.ts` prices `opus` and `haiku` as the models they resolve to.
- Last known versions: CLI 2.1.346; SDK 0.3.353.
- Removal condition: none while Claude can bill a key. Re-record when the account's shape changes.
- Source: `packages/provider-claude/src/api-key.ts`, `env.ts`, `billing.ts`, `adapter.ts` (`detect`,
  `start`).

### CLAUDE-077 — The agent's commands see the key unless the scrub is on, and the scrub starts in the default mode
- Status: active
- Seen in: the same spike (CLAUDE-076), and a second one (2026-12-21, same versions) that started the
  installed Claude Code through the Agent SDK with a decoy key, a throwaway `CLAUDE_CONFIG_DIR`, a
  stand-in for the Messages API playing the model and a proxy refusing every outside connection. It
  ran the same 42 scripted calls in ten cases: Bash and file commands, Writes inside the folder,
  outside it and into protected paths (`.git`, `.claude`, `.vscode`, a shell profile), an MCP tool,
  and a foreground and a background sub-agent.
- Symptom: With only `ANTHROPIC_API_KEY` set, a Bash call `echo KEY=[$ANTHROPIC_API_KEY]` printed
  the key: commands, hooks and stdio MCP servers inherit Claude Code's environment.
  `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` strips credentials from them (`KEY=[]`), but Claude Code then
  starts in its default mode whatever was asked (`system/init` says `permissionMode: "default"`), as
  its own text says. So 32 of the calls reached the permission callback in Full access and Edit
  files alike, as in Ask first, against 0 and 16 without the scrub. A `set_permission_mode` control
  request sent after `initialize` is honored with the scrub still on: it answered
  `{"mode":"bypassPermissions"}` (or `acceptEdits`), `system/init` reported that mode, Full access
  sent no call to the callback and Edit files sent the same 16 as without the scrub, sub-agents
  included, and the commands still printed `KEY=[]`. `apiKeyHelper` also keeps the mode, and the
  helper doesn't pass the key on, but the helper must read the key from somewhere any command can
  read too (a file or the keychain), and Claude Code then sends it as `authorization` as well. The
  key was never written to the config folder in any case.
- Handling: The scrub is set only beside a saved key; the env scrub removes an inherited one. After
  `initialize`, the adapter asks for the thread's mode again (`takeMode`) and keeps it only if the
  answer names it. Read only and Ask first are Claude Code's default mode and need nothing. Once
  the answer names the mode, the session runs in Claude Code's own mode, exactly as on a sign-in:
  Full access asks nothing, Edit files asks what it asks there. When it doesn't (a CLI that refuses
  or ignores the request), the emulation stays: every call reaches the callback, Full access allows
  each one, and Edit files lets an edit tool's file inside the working folder through and asks for
  the rest, a dot-folder or dotfile too, and also the file commands Claude Code's own Edit files lets
  through. The key stays in the CLI's environment; Mythra writes it nowhere but the keychain.
- Proof: `packages/provider-claude/fixtures/claude/permissions-on-key.json` is the second spike's
  scrubbed record. The fake CLI starts in the default mode when scrubbed, takes
  `set_permission_mode` and answers with the mode (`MYTHRA_CLAUDE_FAKE_KEEP_MODE` plays a CLI that
  won't), and its `modeAsks` scenario asks for exactly what the record says that mode asks.
  `api-key.test.ts`: Full access on a key asks nothing while its command prints `KEY=[]`; Edit
  files on a key asks the same as on a sign-in; on a CLI that keeps the default mode, Full access
  still asks nothing. Without `takeMode` the first two fail (the turn runs in `default`, and Edit
  files asks 10 more). `turn.keyOnly` and `turn.scrubbed` in `api-key-billing.json` and the
  `echoKey` scenario show the key reaching a command without the scrub.
- Last known versions: CLI 2.1.346; SDK 0.3.353.
- Removal condition: Claude Code keeps the requested mode with the scrub on (then `takeMode` and the
  emulation go), or keeps the key from subprocesses without it. Record again first:
  `MYTHRA_RECORD=1 node packages/provider-claude/src/live/record-permissions.ts` (no key, no paid
  call), then format the output with Biome.
- Source: `packages/provider-claude/src/env.ts`, `permissions.ts` (`takeMode`, `editInside`),
  `adapter.ts` (`start`, `auto`), `fake/fake-cli.ts`, `fake/mode-asks.ts`, `fake/scenarios.ts`
  (`echoKey`, `modeAsks`), `live/record-permissions.ts`, `live/stand-in.ts`.

## Usage history

### CLAUDE-078 — A request's usage is written once per content block, again on resume, and the logs expire
- Status: active
- Seen in: this PC's Claude Code session logs (2026-12-21), CLI 2.1.346: 1,089 files, 8.6 GB,
  243K lines with usage for about 119K distinct requests.
- Symptom: `<config>/projects/<folder>/<session>.jsonl` writes each content block of an assistant
  message (thinking, text, each tool call) as its own `type: "assistant"` line, and every one
  carries the whole request's `message.usage`; while a reply streams, an early line can hold a
  smaller `output_tokens` than the last. A resumed or forked session copies earlier lines into its
  new file, and sub-agents write under `<session>/subagents/`. Lines Claude Code writes itself (an
  error, a stop) say `model: "<synthetic>"`. `cache_creation` splits cache writes into
  `ephemeral_5m_input_tokens` and `ephemeral_1h_input_tokens`, priced differently. Thinking tokens
  are inside `output_tokens`. Claude Code deletes session logs after `cleanupPeriodDays` (30 by
  default), so the oldest usage disappears from disk.
- Handling: The usage history (decisions/0012) keys a request by `message.id` and `requestId`
  (`uuid` when there is no id), keeps each count's largest value across its copies, and skips
  `<synthetic>`. Input is `input_tokens` alone; cache reads and the two kinds of cache write are
  kept apart, the 1-hour part capped at the total. Rows stay in Mythra's own index after Claude
  Code deletes the file, so the history reaches back to the first scan. Only counts, the model,
  the time, the folder and the session id are stored; no message text.
- Proof: `packages/usage/src/history/fixtures/claude-session.jsonl` and `claude-resumed.jsonl`
  (scrubbed, invented ids) in `scan.test.ts`: one request written in two blocks counts once with
  the larger output, the resumed copy adds nothing, and `<synthetic>` and a quoted `"usage":{` in
  a user's text count nothing; the 1-hour part of a cache write is kept apart, and `report.test.ts`
  prices it at its own rate.
- Last known versions: CLI 2.1.346
- Removal condition: none while Mythra reads Claude Code's logs for usage. Re-check when the log
  format changes.
- Source: `packages/usage/src/history/claude-log.ts`, `scan-file.ts`

### CLAUDE-079 — A session's log names the credential that paid: `login`, `key` or `token`
- Status: active
- Seen in: this PC's Claude Code session logs (2026-12-21), CLI 2.1.346: 12,254 route lines, all
  `credential: "login"`; and a loopback recording with the installed CLI 2.1.346, a throwaway
  config folder, a decoy key and a local stand-in for the Messages API (nothing left the machine).
- Symptom: Before its requests Claude Code writes
  `{"type":"api-request-route","provider":…,"credential":…,"sessionId":…}` into the session's log.
  A sign-in writes `credential: "login"` (`provider: "anthropic"`); `ANTHROPIC_API_KEY` writes
  `"key"` (`provider: "customEndpoint"` with another base URL); an `apiKeyHelper` writes `"token"`,
  as an OAuth token would, so `token` doesn't say who paid. A sign-in's session also writes a
  `session-owner` line naming the account; a key's doesn't. The key itself is never logged.
- Handling: The usage history reads route lines beside usage lines (by the exact marker
  `"type":"api-request-route"`, which quoted text can't match) and stores per session `key` as API
  key and `login` as plan; `token` or no route line stores nothing, and the session counts as plan
  use as before. Mythra's own turns keep their turn's billing. The `session-owner` line is never
  read.
- Proof: `packages/usage/src/history/fixtures/claude-key-session.jsonl` (scrubbed from the loopback
  recording, invented ids) in `scan.test.ts`: the key session is the key's, a route line quoted in
  a user's text says nothing, `login` is the plan's and `token` says nothing.
  `usage-history.test.ts` shows a key session outside Mythra as API-key spend and a sign-in's as
  plan use.
- Last known versions: CLI 2.1.346
- Removal condition: none while Mythra reads Claude Code's logs for usage. Re-check when the log
  format changes.
- Source: `packages/usage/src/history/claude-log.ts`, `billing.ts`

### CLAUDE-080 — With `CLAUDE_CONFIG_DIR`, `.claude.json` lives in that folder too
- Status: deferred (sharing the user's own MCP servers with an extra account, which has no plan item)
- Seen in: 2.0 live check on the PC (M3.38), CLI 2.1.346
- Symptom: Claude Code keeps `.claude.json` (user-scope MCP servers, per-project state and the
  signed-in account) inside `CLAUDE_CONFIG_DIR` when it is set: `auth login` in a throwaway folder
  wrote `.claude.json` and `backups/` there, and the user's `~/.claude.json` was not written. So an
  extra account's sessions don't see the MCP servers the user added at user scope.
- Handling: Mythra never copies `~/.claude.json` into an account's folder: it names the user's own
  account. Extra accounts share `settings.json` (credentials stripped, CLAUDE-003), `CLAUDE.md`,
  skills, agents, commands and output styles; Mythra's own tools and a project's `.mcp.json` reach
  them as usual. Carrying user-scope MCP servers would copy only `mcpServers` into the account's file.
- Proof: live check 2026-12-21 (a throwaway `CLAUDE_CONFIG_DIR`, login started and cancelled).
- Last known versions: CLI 2.1.346
- Removal condition: Claude Code reads user MCP servers from somewhere both folders share.
- Source: `packages/provider-claude/src/accounts.ts`

### CLAUDE-081 — Claude Code's own sub-agents are off only when each tool that starts one is denied
- Status: active
- Seen in: 2.0 on the PC (Morgan asked Haiku for a sub-agent and none appeared), CLI 2.1.346
- Symptom: Claude Code offers the model `Agent` (its older name `Task` still works in a call), `Workflow`
  and, once it is looked up, `SendMessage`, which can wake an earlier agent. An agent started that way
  runs inside Claude Code: no thread, no model of its own to see, nothing to open, steer or stop. Asked
  for "a sub agent", a model that has both takes the built-in one. Denying `Task` alone also denies
  `Agent`, but not `Workflow`.
- Handling: Every session is started with `disallowedTools`: `Agent`, `Task`, `Workflow`, `SendMessage`
  and `ListAgents` (`OWN_AGENT_TOOLS`), so none is offered, and a call to one is answered "No such tool
  available", also inside a forked skill. Mythra's instructions and `mythra_delegate`'s description say
  that it is the way to start a sub-agent. A deny list misses what Claude Code adds next (CLAUDE-035);
  what slips through is shown (CLAUDE-082).
- Proof: `subagents-off.jsonl` and `subagents-on.jsonl`, the installed CLI with the list and without it
  (`live/record-subagents.ts`, free): the first line of each has the tools the model was offered.
  `setup.test.ts` ("turns Claude Code's own sub-agents off in every session"). `mcp.test.ts` holds the
  instructions to `mythra_delegate`. Live 2026-12-22: Haiku, asked to "spin up a sub agent", called
  `mythra_delegate` (`pnpm live:smoke --paid askForSubagent`).
- Last known versions: CLI 2.1.346
- Removal condition: none while Mythra runs sub-agents itself. Record again when Claude Code changes its
  tools.
- Source: `packages/provider-claude/src/options.ts`

### CLAUDE-082 — A skill or slash command that forks still starts a sub-agent of Claude Code's own
- Status: active
- Seen in: 2.0 recordings on the PC, CLI 2.1.346
- Symptom: A skill marked `context: fork` runs as a sub-agent, and the deny list of CLAUDE-081 doesn't stop
  it. Called by the model, its `task_started` names the `Skill` call as `tool_use_id`. Typed as a slash
  command, it names none, and its messages come under a `parent_tool_use_id` no call ever had
  (`forked-command-<name>`). Both are marked `ambient`. Nothing in the thread said that an agent ran.
  An `Agent` call's own result, where that tool is on, says only that the agent was launched: it ends
  with its `task_notification`.
- Handling: Each `task_started` with a `task_type` of `local_agent`, `local_workflow` or `remote_agent`
  gets one `subagent` row, from there to its `task_notification`, whose last words become its summary.
  An `Agent` call is that row itself once its agent starts; a refused one is a failed tool call and never
  an agent. The UI shows the row in the conversation and in the Agents panel as run by the provider
  itself, with nothing to open. Which agents hold the turn is unchanged (CLAUDE-037).
- Proof: `parser.test.ts` ("gives each agent the CLI starts itself one row, from its start to its end")
  replays both recordings of CLAUDE-081.
- Last known versions: CLI 2.1.346
- Removal condition: Claude Code can turn forked skills off, or run them without an agent.
- Source: `packages/provider-claude/src/native-agents.ts`

## Updating Claude Code

### CLAUDE-083 — `claude update` follows the user's channel and installs beside the running version
- Status: active
- Seen in: claude.exe 2.1.346 (its help and texts) and this PC's native install, 2026-12-22. Never run.
- Symptom: The native install keeps each version as a file of its own (`~/.local/share/claude/versions/<version>`:
  three on this PC) and swaps `~/.local/bin/claude`, so a running session keeps its program. `autoUpdatesChannel`
  in settings.json (`latest` or `stable`) decides how far it goes, so the newest release overall can be one
  that `claude update` doesn't install. For an npm, Homebrew or WinGet install the files are replaced in place.
- Handling: `claude update` for the native install; running agents may finish. npm, Homebrew or WinGet
  directly for the others, once no agent runs. The newest version is read from the same channel
  (`https://downloads.claude.ai/claude-code-releases/<channel>`, or npm's tag of that name). Mythra only reads
  settings.json. Claude Code may note the way it was installed in its own `~/.claude.json`, as it does
  when the user runs the command.
- Proof: `packages/provider-claude/src/updates.test.ts` (each layout's command, both channels);
  `apps/engine/src/features/program-updates.test.ts` (agents that go on). No real update was run.
- Last known versions: CLI 2.1.346
- Removal condition: Mythra no longer updates Claude Code. Re-check when the native layout changes.
- Source: `packages/provider-claude/src/updates.ts`

### CLAUDE-084 — `claude update` can end without updating; only its text says why
- Status: active
- Seen in: the texts in claude.exe 2.1.346, 2026-12-22
- Symptom: It says "Another Claude process is updating" (Claude Code also updates itself in the background), "No
  permission to install the update" or "Updates are disabled by your administrator". The exit codes aren't
  documented.
- Handling: An update counts as done only when a newer version answers `--version`. Otherwise the text is put in plain
  words, beside the log and the command to run by hand.
- Proof: `packages/provider-claude/src/updates.test.ts` with `fixtures/claude/update.json`, whose lines are the
  program's texts, not a recording; `program-updates.test.ts` in apps/engine for a failed update.
- Last known versions: CLI 2.1.346
- Removal condition: it reports the result in a documented form.
- Source: `packages/provider-claude/src/updates.ts`, `apps/engine/src/features/program-updates.ts`

### CLAUDE-085 — Claude Code runs newer models than it lists
- Status: active
- Seen in: 2.0 dev build (2026-12-22): CLI 2.1.346 listed Opus 5.5 and Sonnet 5.5 on the day Opus 5.6 and
  Sonnet 5.6 were out; CLI 2.1.356 lists both. Corrected 2026-12-23: this entry said 2.1.346 couldn't run them.
- Symptom: The rows in the initialize answer come with the CLI version. 2.1.346 lists no 5.6 model, says
  nothing about newer ones, and resolves `opus` and `sonnet` to 5.5; 2.1.354 adds both and moves the aliases.
  But the list isn't a limit: the CLI sends any id given with `--model`, and the API decides. The same
  2.1.346 answers as `claude-opus-5-6` when another app passes that id (tens of thousands of replies in this
  PC's session logs), though Anthropic's docs ask for 2.1.354. Sonnet 5.6 on 2.1.346 is unproven: no log has
  a reply from it. On an API key (or signed out) the alias rows are named just "Opus" and "Sonnet", with the
  version only in `resolvedModel` and the description.
- Handling: The list is the CLI's own plus, on a version older than the one that lists them, the models in
  `RELEASES`, by full id and marked `unlisted` (the picker says so on their rows). From `listedFrom` on, the
  CLI's list is final, so one an organization turned off stays out. The default is the newest Opus of
  the resulting list, by version (decisions/0019, G5); the CLI's own only if there's no Opus. If the API
  refuses one, the turn fails (CLAUDE-024, CLAUDE-087). Once an updated CLI lists the model under its alias,
  what was saved by full id still finds it (`findModel`, by `pricingKey`). The engine looks at the program's
  file every 30 s (no process is started) and detects the provider again when it was replaced, so new models
  show without a restart. An alias row without a version in its name gets it from `resolvedModel`. `opus`,
  `sonnet` and `haiku` stay the saved ids, so what was saved by alias moves with it. A model missing from
  `RELEASES` shows up once the CLI lists it.
- Proof: `packages/provider-claude/fixtures/claude/models.json` (both versions' rows, recorded with the
  passive probe) in `models.test.ts`; `defaults.test.ts` (a favorite across the update);
  `apps/engine/src/program-watch.test.ts` replaces a program on disk.
- Last known versions: CLI 2.1.346 (signed in; Opus 5.6 run), 2.1.356 (decoy key and signed out; list only).
- Removal condition: drop a `RELEASES` row once `MIN_CLAUDE_VERSION` reaches its `listedFrom`; the rest when
  the CLI reads its model list from Anthropic at run time.
- Source: `packages/provider-claude/src/models.ts`, `apps/engine/src/program-watch.ts`

### CLAUDE-086 — The plan's name is in the session's account, not in `claude auth status`
- Status: active
- Seen in: CLI 2.1.346 (2026-12-23), signed in with an Ultra plan
- Symptom: The initialize answer's account says `subscriptionType: "Claude Ultra"`. For the same sign-in, `claude auth
  status` says `subscriptionType: "max"` with `planTier: "max_20x"`, so its plan id would name the wrong plan.
- Handling: The label is the initialize answer's `subscriptionType`, as it is. Should that ever be a bare id, the label is
  "Claude subscription", never a plan guessed from it. `auth status` isn't read for the plan.
- Proof: `packages/provider-claude/src/billing.test.ts`; `fixtures/claude/stream.jsonl` holds the recorded account.
- Last known versions: CLI 2.1.346
- Removal condition: Never.
- Source: `packages/provider-claude/src/billing.ts`

### CLAUDE-087 — A refused model can be answered by another one
- Status: active
- Seen in: Claude Code's docs (model-config, "When a model is not available to your account"), read
  2026-12-23. Never seen live: it needs a paid request.
- Symptom: When the API refuses a model for the account, Claude Code can retry the request on another model by
  itself ("Switched to ... because ... is not available"), with no fallback configured. The SDK's types name
  no message for it, so a turn asked of one model could look answered by it.
- Handling: A session on a model Mythra may have added (`RELEASES`) runs with
  `CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK=1` (its name is in the 2.1.346 program), so the request fails with
  "There's an issue with the selected model (...)", and the turn fails naming the model. Other models keep
  Claude Code's own behavior, and so does a `fallbackModel` chain the user put in their Claude settings.
- Proof: `models.test.ts` with the fake CLI's `modelRefused`, which answers as another model unless the
  variable is set. Its frames are synthetic: the message is quoted from the docs' errors page.
- Last known versions: unverified live; CLI 2.1.346 (variable present).
- Removal condition: `RELEASES` is gone (CLAUDE-085), or the SDK reports the switch in a message.
- Source: `packages/provider-claude/src/env.ts`, `usage.ts`

### CLAUDE-088 — `claude update` can stay open long after it said it succeeded
- Status: active
- Seen in: CLI 2.1.346 updating itself to 2.1.357 from the dev build, 2026-12-23
- Symptom: It printed "Successfully updated from 2.1.346 to version 2.1.357" 17 s after it started, with the new
  launcher already in place, and went on for at least 44 s more without printing anything. It last changed its
  `versions` folder 13 s after that line; what it waited for isn't known. Mythra waited for the exit, so an
  update of 17 s took 71 s.
- Handling: When that line arrives and the update installs beside the old version, Mythra looks at the program at
  once, and the update is done if a newer version answers (CLAUDE-084 still holds: the line alone isn't
  enough). The process stays the engine's until it exits: it has the same time limit and ends with the engine.
- Proof: `packages/provider-claude/src/updates.test.ts` with `recorded` in `fixtures/claude/update.json` (what it
  printed); `apps/engine/src/features/program-updates.test.ts` with a stand-in that stays open for a minute.
- Last known versions: CLI 2.1.346
- Removal condition: `claude update` exits when it's done.
- Source: `packages/provider-claude/src/updates.ts`, `apps/engine/src/features/program-updates.ts`

### CLAUDE-089 — A resumed process writes the start of its prompt anew
- Status: unverified
- Seen in: SDK types (`systemPrompt.snapshot`); not measured live
- Symptom: Mythra passes `snapshot: false`, so that edited instructions reach a resumed conversation (CLAUDE-040).
  Claude Code then also builds its own part of the system prompt again. Parts of that can differ from last time: the
  working folder's Git state, auto-memory, or the text itself after an update of the CLI. If one does, the
  prompt cache of the conversation no longer matches. `snapshot: true` would keep it, but then an edited
  instruction is ignored until the next compaction.
- Handling: What Mythra sends is the same on every open and resume. The rest is accepted: an idle process is
  closed only after 65 minutes, when the cache (5 minutes on an API key, an hour on a subscription) is over
  anyway. A resume within the hour (an engine restart, a changed setting) may pay for the prompt again.
- Proof: `packages/provider-claude/src/exactly-once.test.ts` (a resume has the same arguments and `initialize`
  request, except for the session's id). The CLI's own part isn't tested.
- Last known versions: CLI 2.1.346
- Removal condition: the SDK can keep its own part and still take new instructions.
- Source: `sdk.d.ts` (`systemPrompt`); `packages/core/src/engine/idle-close.ts`

### CLAUDE-090 — A wake-up the agent scheduled exists only in its process
- Status: unverified
- Seen in: the tool list of CLI 2.1.346 (`subagents-off.jsonl`) and the SDK's types ("session-scoped cron tasks")
- Symptom: `CronCreate` and `ScheduleWakeup` have the running process start a run later. They aren't in
  `background_tasks_changed`, so a session waiting for one looks idle, and closing it would lose the wake-up silently.
- Handling: A process whose agent called either one is never closed for being idle, also after the wake-up came or
  was deleted. Anything else that ends it (the engine stops, a setting changes) still loses the wake-up.
- Proof: `packages/provider-claude/src/parser.test.ts` ("knows what outlives a run"), with a hand-written call.
- Last known versions: CLI 2.1.346
- Removal condition: Claude Code reports its scheduled wake-ups in the stream, or keeps them across a resume.
- Source: `packages/provider-claude/src/background.ts`

### CLAUDE-093 — A resumed session has forgotten what was allowed "for this session"
- Status: active
- Seen in: CLI 2.1.357, offline recording (2026-12-23)
- Symptom: Rules, folders and the mode given with `destination: "session"` live in the process. After a resume Claude
  Code asks about all of it again.
- Handling: The session keeps what each "Allow for this session" gave: allow rules, folders and the change to
  `acceptEdits`. The engine saves them with the thread, and a resumed process gets exactly these before the first
  message, through `applyFlagSettings` (over stdin, for that process only, no file) and `setPermissionMode`. Claude
  Code then decides as before, so its own checks (a file in `.git`) still ask. In settings a rule is text, so
  backslashes and parentheses are escaped, and one that would read as the whole tool (`*`, empty) isn't kept.
  Whatever Claude Code refuses is asked again. `/clear` starts a new session id, and nothing goes along.
- Proof: `fixtures/claude/session-grants.json` (`live/record-session-grants.ts`): 11 calls asked 11 times after a plain
  resume and once after a restored one. `packages/provider-claude/src/session-grants.test.ts`.
- Last known versions: CLI 2.1.357
- Removal condition: Claude Code keeps a session's permissions across a resume.
- Source: `packages/provider-claude/src/session-grants.ts`

### CLAUDE-094 — A sign-in that ended says so only in words
- Status: active
- Seen in: CLI 2.1.357 (texts read in the program; not seen live)
- Symptom: When the sign-in expires or is revoked, a run ends with "Login expired · Please run /login", "OAuth token
  revoked · Please run /login" or "Not logged in · Please run /login". Without an error code or an HTTP status beside
  it, that was a failure like any other, and `/login` means nothing in Mythra.
- Handling: A failed result whose text asks for `/login`, or begins with "Not logged in", ends the turn with the kind
  `auth`, as the codes `authentication_failed`, `oauth_org_not_allowed` and `verification_required` and a 401 or 403 do.
  The thread then offers **Sign in**. What signing in can't fix (`billing_error`, `account_on_hold`,
  `cloud_credential_error`) isn't `auth`.
- Proof: `packages/provider-claude/src/sign-in.test.ts`, with the CLI's texts.
- Last known versions: CLI 2.1.357
- Removal condition: Claude Code always gives such a result an error code.
- Source: `packages/provider-claude/src/usage.ts` (`classifyFailure`)
