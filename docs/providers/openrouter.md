# OpenRouter quirks (OPENROUTER-)

OpenRouter is a provider of its own in 2.0 (M3.25, decisions/0010). It runs on the user's
`codex app-server`: each thread names OpenRouter as its model provider in its own params, and the
key the user gave Mythra (the same keychain entry dictation uses) is in one variable of the
app-server's environment. Nothing is written to the user's `config.toml` (CODEX-005). The Codex
quirks in [codex.md](codex.md) apply as well; these are the ones OpenRouter adds.

Sources:

- The installed Codex on the PC is `codex-cli 0.177.1`. The spikes ran it with a throwaway
  `CODEX_HOME` and with the user's own home (shared mode), against a local stand-in for OpenRouter's
  Responses API. No OpenRouter key was stored for 2.0 at the time, so no request reached OpenRouter.
- OpenRouter's API reference for the models API, the Responses API, and the key and credits
  endpoints (December 2026).
- 1.x's OpenRouter relay, summarized in CODEX-045.

Code that handles one of these cites it as `// quirk: OPENROUTER-NNN`.

Citations: enforced (since M3.25 landed the adapter in `packages/provider-codex/src/openrouter`).

## What OpenRouter receives

Besides the conversation and the tools, every request from Codex carries the key as
`Authorization: Bearer`, Codex's own `session-id`, `thread-id` and `x-codex-window-id` headers, an
`x-codex-turn-metadata` header (Codex's installation id, the thread and turn ids, and the local
workspace's path), a `prompt_cache_key` and `client_metadata`. Mythra adds `X-Title: Mythra Code`.
Codex sends these to OpenAI too; with OpenRouter they also reach the provider that serves the model.
The recorded header names are in `packages/provider-codex/fixtures/openrouter/loopback-upstream.json`.

## Fixtures

`packages/provider-codex/fixtures/openrouter/loopback.jsonl` is one turn through the real Codex
0.177.1, recorded by `packages/provider-codex/scripts/record-openrouter.ts` against the local
stand-in: the stand-in asks for one command that prints the key's variable, then answers "done".
The script's `--live` mode records the same turn against OpenRouter with a key from the environment
(paid, opt-in).

---

### OPENROUTER-001 — The key's variable reaches every command the agent runs
- Status: active
- Seen in: 2.0 spike on the PC (M3.25), Windows
- Symptom: Codex reads a model provider's key only from the environment variable its `env_key`
  names, in the app-server's own environment, and hands that environment to the agent's shell
  commands (CODEX-031). Without handling, `$env:MYTHRA_OPENROUTER_API_KEY` printed the key.
- Handling: The key is in that one variable of the app-server's environment. It's never in argv, a
  JSON-RPC frame, an event, a log line, the session's init or the detection result. Every
  OpenRouter thread's config sets `shell_environment_policy.set.MYTHRA_OPENROUTER_API_KEY = ""`.
  Codex merges that into the user's own policy, so their `exclude` list stays, and commands see the
  variable blank. A replaced key changes the environment, so new sessions start a new app-server.
- Proof: `openrouter.test.ts` "routes each thread to OpenRouter…" (the fake app-server sees the key
  in its environment only; its argv, the frames, the recording, the events and the init don't hold
  it). The fixture: the real Codex ran the command and it printed `KEY=[]`.
- Last known versions: Codex 0.177.1
- Removal condition: Never.

### OPENROUTER-002 — OpenAI-only tools and services stay on for another model provider
- Status: active
- Seen in: 2.0 spike (M3.25); 1.x relay (CODEX-045)
- Symptom: A thread on another model provider still gets ChatGPT connectors (apps), remote plugins,
  goals, image generation and OpenAI's hosted `web_search`. They're OpenAI services the routed model
  can't use, and 1.x saw OpenRouter turn the cache-only `web_search` into its paid live search.
- Handling: Each OpenRouter thread's config turns them off: `features.apps`, `remote_plugin`, `goals`
  and `image_generation` are false, `apps._default.enabled` is false and `web_search` is
  `"disabled"`. The recorded requests then carry `exec_command`, `write_stdin`, `view_image` and
  Codex's `message_user` namespace only (with a throwaway home; the user's MCP servers add theirs).
- Proof: `openrouter.test.ts` (thread params); `loopback-upstream.json` (the tools Codex sent).
- Last known versions: Codex 0.177.1
- Removal condition: Review on each Codex upgrade; a new OpenAI-only feature needs the same.

### OPENROUTER-003 — Codex sends `namespace` tools, which OpenRouter may refuse for some models
- Status: unverified
- Seen in: a public report of Codex on OpenRouter, tracked as openai/codex#32318 (not seen here)
- Symptom: Every request carries `namespace:message_user[request_user_input]`, and in shared mode
  each MCP server (the user's, and Mythra's own `mythra` server for sub-agents) as a namespace too.
  The report says OpenRouter's Responses API answers "No endpoints found that support the native
  `namespace` tool type" for models that OpenAI doesn't serve, so every turn on such a model would
  fail.
- Handling: None yet. On 0.177.1, neither `non_prefixed_mcp_tool_names` nor
  `defer_async_user_messaging = false` removes the namespaces. A refused request ends the turn with
  OpenRouter's error, which the user sees.
- Proof: none (the stand-in accepts namespaces; `loopback-upstream.json` shows what Codex sends).
- Last known versions: Codex 0.177.1 sends them; OpenRouter not checked.
- Removal condition: A live turn on a model that OpenAI doesn't serve (for example an Anthropic
  model) passes: then obsolete. If it fails, Mythra needs a handling before this ships.

### OPENROUTER-004 — Codex has no metadata for OpenRouter's models
- Status: active
- Seen in: 2.0 recording (M3.25)
- Symptom: Each OpenRouter thread gets a `warning`: "Model metadata for `<model>` not found.
  Defaulting to fallback metadata; this can degrade performance and cause issues." The fallback
  context window would compact too early or too late.
- Handling: The warning is a `diagnostic`, which the timeline doesn't show (CODEX-026). Each thread's
  config sets `model_context_window` from OpenRouter's model list.
- Proof: `openrouter.test.ts` replays the fixture (one diagnostic, and the turn completes) and checks
  the thread params carry `model_context_window`.
- Last known versions: Codex 0.177.1
- Removal condition: Codex reads metadata for a custom provider's models.

### OPENROUTER-005 — Mythra's own model provider id, checked on every thread
- Status: active
- Seen in: 2.0 spike (M3.25)
- Symptom: A thread runs on the model provider its params name, else the user's `model_provider` in
  `config.toml`. A user's own `openrouter` entry can name another key variable or base URL, and a
  thread opened on another provider would bill another account.
- Handling: Threads name `mythra-openrouter`, defined in the same params, so no entry of the user's
  is used or changed. `thread/start` and `thread/resume` report the provider, and any other is
  refused as `billingAmbiguous` before a turn is sent. Before each billed request the session checks
  that the key is still the one it opened with; a replaced or removed key refuses the turn
  (CODEX-003).
- Proof: `openrouter.test.ts` "refuses a turn before Codex sees it…".
- Last known versions: Codex 0.177.1
- Removal condition: Never.

### OPENROUTER-006 — The models API: per-token price strings, variable prices, tool support
- Status: active
- Seen in: OpenRouter's API reference (M3.25)
- Symptom: `GET /api/v1/models/user` lists the models the key's account allows (its provider,
  privacy and guardrail settings), and `/models` lists all of them. Prices are USD per token, as
  strings, and `"-1"` means the price varies. A model without `tools` in `supported_parameters`
  can't run Codex's tools.
- Handling: Detection fetches `/models/user` with the key. If that fails for any reason but a refused
  key (401 or 403), it fetches `/models?supported_parameters=tools` without the key. Only models
  listing `tools` are kept. Prices become USD per million tokens. A variable or missing price is
  unknown, never $0, and a missing cache price counts as the input price. The list is kept in
  `openrouter-models.json` in the engine's data folder, so an offline start still has it, and each
  detection ("Check again") refreshes it. With a list in hand, detection waits at most 2.5 s for a
  fresh one and then answers with the kept list while the fetch goes on, because a send right
  after start-up waits for every provider's first detection. Prices are estimates, because the
  provider that serves a request can charge a little differently. They're matched by the exact
  model id.
- Proof: `openrouter.test.ts` "lists the models that take tools…"; `apps/engine/src/openrouter.test.ts`
  (prices by the exact id; titles never go to a free route).
- Last known versions: OpenRouter API, December 2026
- Removal condition: Review if OpenRouter changes its models API.

### OPENROUTER-007 — Reasoning efforts
- Status: active
- Seen in: 1.x relay (CODEX-045); OpenRouter's API reference
- Symptom: OpenRouter takes `low`, `medium` and `high` for every model that lists `reasoning`, and
  turns them into a token budget for models that use one. 1.x saw other efforts refused.
- Handling: Models that list `reasoning` offer low, medium and high. Other models offer no effort.
- Proof: `openrouter.test.ts` (the model list).
- Last known versions: OpenRouter API, December 2026
- Removal condition: OpenRouter lists each model's efforts.

### OPENROUTER-008 — Tool schemas whose `required` names undeclared properties
- Status: unverified
- Seen in: 1.x relay (CODEX-045)
- Symptom: Some upstreams behind OpenRouter (Google's) refuse a tool schema whose `required` lists a
  property it doesn't declare (`INVALID_ARGUMENT` with `function_declarations` or `required[`).
  MCP servers can ship such schemas.
- Handling: None. The turn ends with the upstream's error, which names the tool.
- Proof: none.
- Last known versions: 1.x with Codex 0.172
- Removal condition: A live turn on a Google model with the user's MCP servers passes.

### OPENROUTER-009 — A refused key, and the credits left: `/key` and `/credits`
- Status: active
- Seen in: OpenRouter's API reference (M3.34). No 2.0 OpenRouter key was on the PC, so only a local
  stand-in answered.
- Symptom: `GET /api/v1/key` answers any key, free: its `label`, `usage`, and its own spending
  `limit` (USD, null for none) with `limit_remaining` and `limit_reset` (`daily`, `weekly`,
  `monthly` or null). A key OpenRouter refuses gets 401. `GET /api/v1/credits`, also free, answers
  the account's `total_credits` and `total_usage` (USD bought and used), but only to a key that may
  see the account's billing: an organization member's key that isn't an admin's gets 403. The
  model list alone can't show a refused key while a kept list answers (OPENROUTER-006), so a refused
  key showed as an error, not as "Key rejected".
- Handling: Detection asks `/key` beside the model list, with the key as `Authorization: Bearer`. A
  401 or 403 there, or a refused `/models/user`, shows the key as rejected (`apiKey.rejected`:
  "Key rejected" in Settings, "was rejected" in the picker), whatever the kept list says; any other
  failure of `/key` changes nothing. The adapter's credits source (`capabilities.credits`) reads
  both: the account's balance is `total_credits - total_usage`, a key limit's remainder is
  `limit_remaining`, and the lower is shown, with which one it is. `/key` must answer, or the read
  fails and the Usage page says "Credits unavailable", never an older number. The engine reads them
  when a window opens (the sidebar shows them; not again within a minute), when the Usage page opens,
  when OpenRouter becomes ready, after each turn on it ends, and after the key changes, one read at a
  time and never on a timer. The key never reaches a message, a log line or an event.
- Proof: `key-credits.test.ts` against a loopback stand-in: a 401; a 403 while a kept list answers;
  an accepted key and a `/key` outage, both still ready; the credits bounded by the account, by the
  key, by whichever is lower, with `/credits` refused, and with `/key` down or refusing.
  `apps/engine/src/features/credits.test.ts`: when the engine reads, and that a failed read
  publishes no number.
- Last known versions: OpenRouter API, December 2026
- Removal condition: Review if OpenRouter changes `/key` or `/credits`.

### OPENROUTER-010 — An inference key can't read its usage history
- Status: active
- Seen in: OpenRouter's API reference (December 2026, M3.35).
- Symptom: Per-day and per-model usage (`/api/v1/activity`) answers only a provisioning key, which
  can't run models. An inference key reads only totals (`/key`, OPENROUTER-009), and a single
  request's cost only by its generation id.
- Handling: The usage history takes OpenRouter's requests from Codex's rollouts on Mythra's
  OpenRouter route (CODEX-065) and from Mythra's own turns, priced at its maker's rates (an
  `anthropic/` or `openai/` model by that vendor's entry, a `:free` one at nothing). It calls no
  OpenRouter API for the history.
- Proof: `packages/usage/src/history/fixtures/codex-openrouter.jsonl` in `scan.test.ts`, and
  `report.test.ts` "prices a model OpenRouter routed by its maker's entry".
- Last known versions: OpenRouter API, December 2026
- Removal condition: OpenRouter lets an inference key read its own activity.
- Source: `packages/usage/src/history/codex-log.ts` (`codexProvider`), `report.ts` (`historyPrice`)
