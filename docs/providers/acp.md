# ACP quirks (ACP-)

Harvested in M0.7 from Mythra Code 1.x's Cursor adapter, for the 2.1 ACP adapter (`provider-acp`). 1.x
drove the official Cursor Agent CLI in `acp` mode. Most entries are Cursor-specific behaviour on top of
ACP; a generic ACP adapter should keep them behind capability checks rather than provider names.

Sources:

- **1.x** is `m17h/Mythra-Code` at `a50aedc` (Release 1.37.3). `cursor.rs` means
  `src-tauri/src/cursor.rs`. Commit hashes refer to its history.
- Cursor Agent versions weren't recorded by 1.x; "Last known versions" uses the date of the evidence.

Code that handles one of these cites it as `// quirk: ACP-NNN`.

The Cursor adapter (M3.26, `packages/provider-cursor`) keeps its own registry,
[cursor.md](cursor.md). The entries here that apply to it are carried over there as `CURSOR-0xx`
and cited by those IDs. This file stays the starting point for a generic ACP adapter and isn't
enforced.

---

### ACP-001 — Denying permission requests doesn't make Cursor read-only
- Status: active
- Seen in: 1.x (`730e700`, `e55103d`)
- Symptom: Cursor never asks before editing inside the workspace, so auto-denying permission requests still
  let a "Read-only" turn change files.
- Handling: Switch the session to Cursor's `ask` mode on every Read-only turn (and to `agent` on every other
  turn, because the mode persists on a loaded session). Use only what the session advertised: the `mode`
  config option first, then the legacy `modes` list; options can come grouped
  (`[{ group, name, options: [...] }]`). If no ask mode is advertised, or the switch fails, refuse the turn
  before sending the prompt. Keep auto-deny as a second layer and add a one-line read-only notice.
- Proof: replay fixture of `session/new` advertising grouped modes; adapter sends the mode switch before
  `session/prompt`. A second fixture with no ask mode → turn refused, no prompt written.
- Last known versions: Cursor Agent, 2026-11-29
- Removal condition: Cursor enforces a read-only permission on edits.
- Source: cursor.rs:1990-2047, :2234-2247; commits `730e700`, `e55103d`

### ACP-002 — "Always" permission answers are saved to the user's global Cursor allowlist
- Status: active
- Seen in: 1.x (`730e700`)
- Symptom: Answering with an "always" option writes to `~/.cursor/cli-config.json`, which outlives the turn
  and the app.
- Handling: Automatic answers use `allow_once` / `reject_once` only. If a one-off option isn't offered,
  cancel the request (Cursor treats that as a refusal) or fall through to asking the user. Offer
  "always" to the user only with its scope stated ("saved in Cursor's own settings").
- Proof: replay fixture of `session/request_permission` with `allow_always` and `allow_once`; the automatic
  path picks `allow_once`; without a reject option the response is a cancel.
- Last known versions: Cursor Agent, 2026-11-29
- Removal condition: Never.
- Source: cursor.rs:1476-1510; src/lib/approvalChoices.ts:372-385

### ACP-003 — Never call `authenticate` automatically; it can open a browser
- Status: active
- Seen in: 1.x (`dc1b15d`)
- Symptom: `authenticate(cursor_login)` opens a browser when credentials expired, including during
  background model refreshes and unattended turns.
- Handling: Start ACP with the CLI's existing auth state. Only an explicit "Sign in" action may call
  `authenticate`. If ACP rejects auth, show "signed out" and stop.
- Proof: contract test that the adapter never sends `authenticate` outside the sign-in command.
- Last known versions: Cursor Agent, 2026-10-15
- Removal condition: Never.
- Source: cursor.rs:1876-1896; commit `dc1b15d`

### ACP-004 — Windows: Cursor's installer ships cmd/PowerShell launchers over a private Node
- Status: active
- Seen in: 1.x (`1253a05`)
- Symptom: The native Windows installer puts `agent.cmd` and a PowerShell launcher in
  `%LOCALAPPDATA%\cursor-agent`, backed by `versions\<v>\node.exe` + `index.js`. Starting the `.cmd`
  goes through `cmd.exe` (quoting, console window, broken stdio framing). The installer updates PATH,
  which a running GUI process doesn't see.
- Handling: Look in `%LOCALAPPDATA%\cursor-agent` for `agent.exe` / `cursor-agent.exe`; otherwise launch the
  newest `versions\<v>\node.exe index.js` directly. Re-check presence on use (cached runtime may vanish
  after an update).
- Proof: Windows launch fixture with a fake `cursor-agent\versions\2026.11.1\{node.exe,index.js}` tree.
- Last known versions: Cursor Agent Windows installer, 2026-08-15
- Removal condition: Cursor ships a native `agent.exe`.
- Source: cursor.rs:1090-1140; commit `1253a05`

### ACP-005 — `session/prompt` lasts the whole turn; handshakes need deadlines
- Status: active
- Seen in: 1.x
- Symptom: A blanket RPC timeout kills long turns; no timeout lets a wedged agent hang everything.
  `session/new` and `session/load` cold-start every MCP server the session declares, which can take
  minutes.
- Handling: `session/prompt`: no deadline, bound to the process lifetime (Stop kills the process).
  `session/new`/`session/load`: 180 s. Everything else: 45 s. Every stdin write (lock + write + flush)
  shares its own deadline.
- Proof: subprocess fake that stalls on `initialize` → 45 s failure; long `session/prompt` survives.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: Never.
- Source: cursor.rs:39-63, :612-615, :733-750

### ACP-006 — A failed or timed-out write poisons the stream
- Status: active
- Seen in: 1.x
- Symptom: A write that timed out may have sent part of a JSON line; nothing after it can be framed.
- Handling: Retire the transport: settle every waiting request with the cause, kill the process, and start
  a fresh process for the next turn. Kill first, without waiting for the stdin lock (a blocked writer holds
  it). Settle before killing so the error names the real cause, not "connection closed".
- Proof: subprocess fake that stops reading stdin; Stop still ends the run within the kill deadline.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: Never.
- Source: cursor.rs:550-560, :640-670

### ACP-007 — `session/load` replays old updates
- Status: active
- Seen in: 1.x
- Symptom: Loading a session replays previous `session/update`s; emitted under the new turn they duplicate
  history.
- Handling: Drop updates that arrive during `session/load`, or tag them as history and never as the current
  run's output.
- Proof: replay fixture: `session/load` followed by replayed `agent_message_chunk`s, then a new prompt.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: Never (ACP spec behaviour).
- Source: cursor.rs:189-192

### ACP-008 — Late `session/update` after the prompt result
- Status: active
- Seen in: 1.x
- Symptom: Cursor can deliver `session/update`s after the `session/prompt` result. Treating them as fresh
  work flips a finished thread back to running forever; a new tool after the result appears below the
  final answer. A late *status* update for a known tool can still refine it.
- Handling: Mark a turn finished on its result. Afterwards accept only refinements of known tool calls;
  drop new text chunks and new tools; never reopen the run.
- Proof: replay fixture with a text chunk and a `tool_call_update` after the result.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: Never.
- Source: src/lib/cursorEvents.ts:32-38, :431-456, :520-522

### ACP-009 — No message-completed signal; text before and after tool calls
- Status: active
- Seen in: 1.x
- Symptom: ACP streams `agent_message_chunk`s with no "message done". Cursor writes text both before and
  after tools; putting it all on the first row puts the final answer above the work.
- Handling: A *new* tool call ends the current text segment; updates to an existing tool don't. Skip empty or
  non-text chunks so they don't open an empty segment.
- Proof: replay fixture text → tool → text → result → two assistant segments in order.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: ACP adds message boundaries.
- Source: src/lib/cursorEvents.ts:103-106, :427-445

### ACP-010 — Output can arrive before the start acknowledgment
- Status: active
- Seen in: 1.x
- Symptom: The first notification (or a permission request) can precede the reply that admits the turn.
- Handling: Register the run before writing `session/prompt`; accept its output while `starting`. Output from
  another (older) process may enrich history but can't take over the accepted run's state.
- Proof: replay fixture with `session/update` before the prompt's ID is known.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: Never.
- Source: src/lib/cursorEvents.ts:306-316, :427-429

### ACP-011 — Steering is a second `session/prompt` with no defined ordering
- Status: active
- Seen in: 1.x
- Symptom: ACP has no steer. 1.x queued another `session/prompt` on the same session while the first ran;
  ACP doesn't say how their completions order.
- Handling: Treat the run as the set of admitted prompts; it ends (one terminal event) only when the last
  settles. A steer either joins before the end or is refused. Any failed steer makes the run an error
  (the user's added instructions were lost). Write prompts in admission order.
- Proof: subprocess fake that completes the steer before the primary; one terminal event, correct status.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: ACP adds steering.
- Source: cursor.rs:225-410, :754-800, :2408-2430

### ACP-012 — Usage: `usage_update` snapshots are cumulative; don't add the result total again
- Status: active
- Seen in: 1.x
- Symptom: In-turn `usage_update` snapshots share one cumulative baseline per session; the final result
  repeats the total. Billing counters include the conversation prefix many times.
- Handling: If a turn reported `usage_update`, ignore the result's totals for billing; use only explicit
  context fields for occupancy. An older process's late snapshot can't reset the baseline.
- Proof: replay fixture with two `usage_update`s then a result with totals.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: Never.
- Source: src/lib/cursorEvents.ts:37-38, :194-200, :230-252, :490-510

### ACP-013 — Sign-in status: cached credentials report "authenticated" even when the account read fails
- Status: active
- Seen in: 1.x (`3645e08`, `dc1b15d`)
- Symptom: `agent status --format json` reports authenticated from cached credentials even when the
  account request fails. Enterprise accounts may have no email. Missing email isn't sign-out.
- Handling: Connected = authenticated plus some account evidence. Unknown → allow a passive ACP attempt
  from saved credentials (ACP rejects unusable auth without a browser). Bound the probe; share an
  in-flight probe; a sign-in started meanwhile invalidates older results.
- Proof: unit tests of the status parser for each JSON shape.
- Last known versions: Cursor Agent, 2026-10-15
- Removal condition: Never.
- Source: cursor.rs:1206-1260, :1351-1420; commits `3645e08`, `dc1b15d`

### ACP-014 — No system channel; instructions ride in a user message
- Status: active
- Seen in: 1.x
- Symptom: Cursor has no system prompt input. Instructions in a user message stay in history and can be
  lost to summarization. Cursor reads AGENTS.md, CLAUDE.md and `.cursor/rules` itself, so injecting those
  duplicates them.
- Handling: Don't inject files Cursor reads itself. Send Mythra's own snapshot only when it changes, when
  the session is unknown to the engine, and every N turns; record delivery only after the prompt
  succeeds. Steers never carry it.
- Proof: PLAN's "exactly once" fixture, ACP variant.
- Last known versions: Cursor Agent, 2026-11-29
- Removal condition: ACP adds a system channel.
- Source: cursor.rs:78-141, :2050-2061; commit `730e700`

### ACP-015 — MCP servers are fixed at session creation
- Status: active
- Seen in: 1.x
- Symptom: ACP announces MCP servers on `session/new`/`session/load`; you can't add Mythra's `/mcp` tools to
  a running session.
- Handling: Attach `mythra` MCP tools when creating or loading the session; a change needs a new session.
  Skip names Cursor already loads itself and transports it didn't advertise.
- Proof: adapter test: tool set change → new session, not a silent no-op.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: ACP adds dynamic MCP.
- Source: cursor.rs:502-503, :2195-2200

### ACP-016 — Model picker is an extension, and the catalog read needs a cwd
- Status: active
- Seen in: 1.x
- Symptom: Cursor's models come from `cursor/list_available_models`, and selection goes through the
  session's `configOptions` entry with `category: "model"`. The catalog call needs a working directory;
  using a shared temp folder exposes it to the agent.
- Handling: Declare `clientCapabilities._meta.parameterizedModelPicker: true` in `initialize`; read models
  from the extension; select via the advertised model config option. Run catalog reads in an empty
  engine-owned folder. Requested effort isn't evidence it was applied.
- Proof: replay fixture of `initialize` + model list + `session/set_config_option`.
- Last known versions: Cursor Agent, 2026-11
- Removal condition: ACP standardises model selection.
- Source: cursor.rs:1883-1896 (`initialize_cursor`), :1898-1934, :1936-1940; src/lib/cursorEvents.ts:277-278

### ACP-017 — Declare no client fs or terminal capabilities unless 2.1 implements them
- Status: active
- Seen in: 1.x
- Symptom: If the client declares `fs.readTextFile`/`writeTextFile` or `terminal`, the agent routes file
  and command work through the client, which then has to enforce permissions itself.
- Handling: 1.x sent `fs: { readTextFile: false, writeTextFile: false }, terminal: false`. Keep that unless
  2.1 deliberately implements them with the engine's own checks.
- Proof: handshake fixture asserting the capabilities sent.
- Last known versions: ACP protocol version 1
- Removal condition: 2.1 implements client fs/terminal.
- Source: cursor.rs:1883-1896

### ACP-018 — WSL: paths in ACP payloads must be Linux paths
- Status: active (if 2.1 supports Cursor in WSL)
- Seen in: 1.x (`2825f29`)
- Symptom: WSL's `--cd` accepts Windows paths, but ACP payloads and MCP launch records are read by the Linux
  process and need `/mnt/<drive>/…`. The Linux side reads the WSL user's `~/.cursor/mcp.json`, not the
  Windows one.
- Handling: Translate every path crossing into a WSL agent; read config from the WSL home; bound those
  reads.
- Proof: unit test of the path translator.
- Last known versions: 2026-11
- Removal condition: 2.1 drops WSL.
- Source: cursor.rs:1013-1015, :1067-1069

### ACP-019 — Stop must be idempotent
- Status: active
- Seen in: 1.x
- Symptom: Stop on a turn that already exited returned an error the UI showed instead of settling.
- Handling: Stop means "not running when this returns"; an already-ended turn is success. Only the live
  process can attest a question still needs an answer; historical notifications can't reopen one.
- Proof: lifecycle table: Stop after exit → settled, no error.
- Last known versions: 2026-11
- Removal condition: Never.
- Source: cursor.rs:2470-2475, :2594-2596
