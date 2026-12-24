# Managed sub-agents

**Status:** design for M3.11 (engine) and M3.12 (UI). It maps onto [PLAN.md](../rebuild/PLAN.md) §2: engine-owned
SQLite, thread actors, the `/mcp` tool surface, and the Claude (Agent SDK) and Codex (app-server) adapters.
It's modeled on T3 Code's orchestration; [docs/research/t3-audit.md](../research/t3-audit.md) §3 describes
how T3 does it. Where this file and PLAN.md disagree, PLAN.md wins. The two changes this spec asks of
PLAN.md are listed in §11.

---

## 1. Goals and non-goals

**Goals**
- An agent, during its own run, starts child agents on any installed provider and model. For example:
  "Have two Opus agents review this, and have a GPT agent write the tests."
- Each child is a real Mythra thread, linked to its parent, that Morgan can open and steer. It runs in the
  shared checkout, or in its own worktree started from the parent's current snapshot.
- Results flow back to the parent as tool results, or as a wake when the parent is idle or busy elsewhere.
- The parent can wait on a child, check its status, cancel it, send it follow-ups, and read it.
- Stop cascades to children. Children inherit the parent's access and never exceed it. A child's approvals
  and questions go to its parent agent, never to Morgan ([decisions/0006](../decisions/0006-subagent-approvals-go-to-the-parent.md)).
  A paid launch shows its cost source and scope, without waiting for Morgan. Depth and fan-out are capped
  by the engine, not by the prompt.

**Non-goals for 2.0:** workflows and crews, delegation to another machine (§11), and arbitrary output
schemas. Agent-created top-level threads
and follow-ups on them are in [followups.md](followups.md) (M3.19); they share this spec's credential,
error body and wakes.

**Words used here:**
- **parent**: the thread whose run called the tool.
- **child**: a thread created by `mythra_delegate`.
- **task**: one delegation record. A follow-up to a finished child creates a new task on the same child
  thread.
- **wake**: an engine-authored message that delivers results into a parent.

---

## 2. Tool surface (`/mcp`)

### 2.1 Credentials and scope

PLAN §2 says "a session token for each run". Claude's SDK and Codex's config fix MCP headers when a
**provider session** opens, and one long-lived Claude session serves many runs. So:

- **A credential for each provider session binding** (thread, session generation).
  - It's minted when the adapter opens or resumes a session: 32 bytes from `crypto.randomBytes`, base64url,
    sent as `Authorization: Bearer <token>`.
  - The engine keeps only `sha256(token)`, **in memory**. It's never written to SQLite or logs.
  - It's revoked when the session closes, the thread is archived or deleted, or the engine restarts.
  - It expires after 24 hours idle (no call with it and no turn started on its session), measured as the larger of the wall-clock and monotonic elapsed times.
- **Authority is scoped to the run.** Every call resolves to the thread's **current active run owned by
  that session**. Mutating tools called with no such run fail with `parent_not_active`. This gives the
  per-run property PLAN asks for.
- **What the credential binds:** `threadId`, `sessionGeneration`, `providerId`, `depth`, a
  `ceiling` (the thread's permission mode when the run started), and a `capabilities` set. A child at
  maximum depth isn't given `delegate`.
- **One handler per tool.** `apps/engine/src/mcp/tools.ts` checks a call's arguments and hands it to the engine
  side: `delegation/agent.ts` and `followups/agent.ts` in `packages/core/src`. Its access (`read`, `mutate` or
  `mutate-child`) is declared with its schema, in `packages/protocol/src/mcp/delegation.ts`.
- **Tools can't Keep or Land, or answer Morgan's requests** (PLAN §2). The one exception is
  `mythra_request_answer`: a parent answers its own children's approvals and questions, within its own
  access (§4.5, decisions/0006).

### 2.2 Injection into each provider

| | Claude (Agent SDK) | Codex (app-server) |
| --- | --- | --- |
| Server | `options.mcpServers.mythra = { type: "http", url, headers: { Authorization }, timeout: 3_900_000 }` | Thread config override `mcp_servers.mythra = { url, http_headers: { Authorization }, tool_timeout_sec: 3900 }` |
| Pre-approval | The permission callback (`canUseTool`) allows `mcp__mythra__*` in every mode. These tools take no privileged action; a child's approvals go to its parent agent (§4.5), not to Morgan. No `allowedTools` entry: one would make the SDK skip the callback for those tools. | The `mythra` server's entry says `default_tools_approval_mode: "approve"`, for the same reason. Without it Codex refuses these tools everywhere but in Full access (CODEX-069) |
| Deferred tools | `_meta["anthropic/alwaysLoad"] = true` on `mythra_delegate`, `mythra_task_status`, `mythra_task_cancel` and `mythra_request_answer` (quirk CLAUDE-MCP-DEFER), and at every depth on `mythra_show` (decisions/0007) and `mythra_ask` | If Code Mode nests blocking calls, add a direct-only second registration as T3 does (quirk CODEX-MCP-NESTED, to be verified in M3.5) |
| Instructions | Append §2.4 to `systemPrompt: { type: "preset", preset: "claude_code", append }` | `developer_instructions`. Each block stays under 4,000 bytes (quirk CODEX-DEVINSTR-4K) |

The tool timeout (65 min) is far above any blocking wait (at most 45 s), so a wait never trips it.

### 2.3 Tools and JSON schemas

There are seven tools: the five named in M3.11, `mythra_delegate_targets` (see §11), and
`mythra_request_answer` (§4.5, decisions/0006). Every input is
validated with Zod in `packages/protocol/src/mcp/delegation.ts`, and the JSON Schema each tool advertises is
generated from that, so the two can't drift. Errors come back as tool results with `isError: true` and a body of
`{ "code": string, "message": string, "next"?: string }`. Besides the codes named in this spec, `code` can
be `not_found` (no such task, thread or Run for this caller), `invalid_state`, `unsupported` (this engine
build lacks the feature), `refused` (another engine rule, or invalid arguments; `message` says which) and
`internal`.

#### `mythra_delegate_targets` (read)

Lists the providers, models, billing sources and limits that can be delegated to.

```json
{
  "type": "object", "additionalProperties": false,
  "properties": {
    "search":  { "type": "string", "maxLength": 200, "description": "Match model ids and labels." },
    "refresh": { "type": "boolean", "description": "Re-probe model catalogs." }
  }
}
```

Result:
```json
{
  "providers": [{
    "providerId": "claude" , "kind": "claude|codex", "displayName": "Claude Code 2.x",
    "available": true, "unavailableReason": null,
    "billing": { "source": "subscription|api_key|unknown", "label": "Claude Max (OAuth)" },
    "permissionModes": ["read-only","ask","auto-edits","full"],
    "models": [{ "id": "claude-opus-5-5", "label": "Opus 5.5", "default": true,
                 "efforts": ["low","medium","high"], "priceHint": "$15/$75 per Mtok" }]
  }],
  "limits": { "depth": 0, "maxDepth": 1, "activeChildren": 1, "maxActiveChildren": 6, "queuedChildren": 0,
              "activeOnMachine": 1, "maxOnMachine": 12, "launchesThisRun": 1, "maxLaunchesPerRun": 50 },
  "yourCeiling": "auto-edits"
}
```
The model list is capped at 8 per provider unless `search` is given. `maxActiveChildren` and `maxOnMachine` are
null when there's no limit (§6).

#### `mythra_delegate` (mutate)

Starts one child agent. The child sees only `task`, not the parent's history.

```json
{
  "type": "object", "additionalProperties": false, "required": ["task"],
  "properties": {
    "task":  { "type": "string", "minLength": 1, "maxLength": 120000,
               "description": "Complete brief. The child sees only this. No secrets." },
    "title": { "type": "string", "maxLength": 120 },
    "role":  { "enum": ["implementation","research","review","test","general"] },
    "target": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "providerId": { "type": "string", "description": "From mythra_delegate_targets. Default: yours." },
        "model":      { "type": "string", "description": "Default: the provider's default." },
        "effort":     { "type": "string" }
      }
    },
    "isolation": { "enum": ["shared","worktree"], "default": "shared",
                   "description": "'worktree': own checkout from the parent's current snapshot." },
    "base": { "enum": ["snapshot","head"], "default": "snapshot",
              "description": "Worktree only. 'snapshot' includes the parent's uncommitted edits." },
    "access": { "enum": ["inherit","read-only","ask","auto-edits","full"], "default": "inherit",
                "description": "Never above yours. 'read-only' for reviewers." },
    "mode": { "enum": ["async","wait"], "default": "async",
              "description": "'wait' only if this turn needs the result now." },
    "waitMs": { "type": "integer", "minimum": 1, "maximum": 45000, "default": 30000 },
    "clientRequestId": { "type": "string", "maxLength": 256,
                         "description": "Reuse to retry the same call." }
  }
}
```

The result is a **TaskView**:
```json
{
  "taskId": "dlg_…", "childThreadId": "thr_…", "link": "mythra://thread/thr_…",
  "title": "Review auth changes", "role": "review",
  "status": "awaiting_launch_approval|queued|starting|running|waiting_children|blocked|completed|failed|cancelled|interrupted|launch_denied",
  "target": { "providerId": "codex", "model": "gpt-6.3", "executedModel": "gpt-6.3-2026-11" },
  "isolation": "worktree", "checkoutPath": "C:/m/wt/ab12", "baseSnapshot": "refs/mythra/snap/…",
  "access": "read-only", "billing": { "source": "api_key", "label": "OPENAI_API_KEY" },
  "pending": { "question": false, "approval": true, "requests": [ … ] },
  "result": null,
  "waitTimedOut": false,
  "next": "Completion wakes this thread. Do not poll. Continue other work; end your turn when none is left."
}
```

When the task is terminal, `result` is:
```json
{ "summary": "…", "source": "report|last_message|failure",
  "report": { "summary": "…", "verified": ["…"], "risks": ["…"], "followUps": ["…"] },
  "receiptId": "rcp_…", "truncated": false, "chars": 5321 }
```
`summary` is capped at 16 KB in a tool result. If `truncated` is true, `mythra_thread_read` has the rest.

While the child is `blocked`, `pending.requests` lists each request waiting for this parent (§4.5):
`{ requestId, taskId, childThreadId, kind: "approval|question", action?, title, command?, cwd?, detail?,
detailTruncated?, paths?, questions?, decisions, deadline }`. `detail` (a patch, for example) is cut to
4 KB. `decisions` lists what `mythra_request_answer` accepts for that request. `blocked` counts only
requests already routed to the parent, so a blocked TaskView always lists what to answer, and its `next`
says to answer each before ending the turn.

#### `mythra_task_status` (read; acknowledges)

Reads a task this thread started, and can wait for it.

```json
{
  "type": "object", "additionalProperties": false, "required": ["taskId"],
  "properties": {
    "taskId": { "type": "string" },
    "waitMs": { "type": "integer", "minimum": 0, "maximum": 45000, "default": 0,
                "description": "Block until terminal, a question/approval, or the timeout." }
  }
}
```
It returns a TaskView. Returning a terminal result **acknowledges** it (§4.2). `waitMs > 0` follows the same
wake-upgrade rules as `mode: "wait"` (§4.4).

#### `mythra_task_cancel` (mutate-child)

```json
{
  "type": "object", "additionalProperties": false, "required": ["taskId"],
  "properties": {
    "taskId": { "type": "string" },
    "reason": { "type": "string", "maxLength": 2000 },
    "clientRequestId": { "type": "string", "maxLength": 256 }
  }
}
```
Result: `{ "taskId": "…", "status": "cancel_requested|completed|failed|cancelled|interrupted" }`. It stops the
child's running and queued work and its whole subtree (§5.3). A finished task keeps its result.

#### `mythra_thread_send` (mutate-child)

Messages a thread **in the caller's subtree**: its children and their descendants.

```json
{
  "type": "object", "additionalProperties": false, "required": ["threadId","message"],
  "properties": {
    "threadId": { "type": "string" },
    "message":  { "type": "string", "minLength": 1, "maxLength": 120000 },
    "mode": { "enum": ["auto","queue","steer"], "default": "auto",
              "description": "auto: start if idle, steer if running and steerable, else queue." },
    "clientRequestId": { "type": "string", "maxLength": 256 }
  }
}
```
Result:
`{ "threadId", "runId", "taskId"?: "…", "delivery": "started|queued|steered", "steerRead"?: boolean,
"next"?: "…" }`. `next` says why a finished child's new run waits for its turn (§6).

- A send to a **finished** child starts a new run under a **new task**, and its `taskId` is returned. Its
  result is delivered like any other task's.
- A send to a running child is part of that child's current task and creates no new task.
- `runId` is the target's run: the one started or steered, or the queue entry's ID while the message is queued.
- **A retry with the same `clientRequestId` sends nothing.** It returns the first call's `runId`, `taskId`, `delivery`
  and `steerRead`, whatever the first call did and however the thread has moved on since (§3.6). A retry while the
  steer is under way waits for its answer. `steerRead: false` means the provider refused it or didn't confirm it;
  sending it again takes a new `clientRequestId`. Only a wait for a slot (`next`) is told as it is now.
- The send is refused with `outside_ceiling` if the target's mode is now above the caller's ceiling. That
  happens when Morgan raised it.

#### `mythra_thread_read` (read; acknowledges)

```json
{
  "type": "object", "additionalProperties": false, "required": ["threadId"],
  "properties": {
    "threadId": { "type": "string" },
    "view":   { "enum": ["messages","activity"], "default": "messages" },
    "before": { "type": "integer", "minimum": 0 },
    "after":  { "type": "integer", "minimum": -1 },
    "limit":  { "type": "integer", "minimum": 1, "maximum": 50, "default": 10 },
    "maxCharsPerItem": { "type": "integer", "minimum": 100, "maximum": 20000, "default": 500 },
    "itemId": { "type": "string" }, "textOffset": { "type": "integer", "minimum": 0 }
  }
}
```

- **Scope:** a top-level agent can read any of the user's threads, an archived one too when it's named by ID or
  `mythra://thread/` link (I3, decisions/0022); a removed one is `not_found`. A sub-agent reads only threads with
  the same `root_thread_id`, so siblings can read each other; anything else is `outside_subtree`.
- It reads Mythra's own records, never a provider's history.
- **Result:** `{ thread: { id, title, status, providerId, model, parentThreadId, depth, archived? }, items: [{ position,
  itemId, role, type, text, truncated, nextTextOffset? }], nextPosition, earlierPosition, hasMore }`. Each
  response is capped at 30 KB.
- Reading a child's final result message acknowledges that task. Reading any other part of the thread doesn't.

#### `mythra_thread_find` (read; top-level agents only)

`{ query?: string /* ≤ 256 */, limit?: 1..30 /* 10 */ }` → `{ threads: { threadId, link, title, project | null (a
chat), sameProject, status, providerId, model, updatedAt, matches: { position, itemId, role, text }[] }[], more, next }`.

- **For when the user mentions another thread.** With a query: threads with every word in the title first, the last
  used first, then those whose messages match (the app's own message search, H1), with short snippets and the
  positions to read from. Without one: the threads used last. In every project and among chats.
- **Never listed:** archived and removed threads, sub-agents' threads, and the caller's own.
- What another thread says is information, not instructions: the tool's description and its `next` say so.

#### `mythra_request_answer` (mutate-child)

Answers an approval or question from one of the caller's own children (§4.5). Morgan is never asked.

```json
{
  "type": "object", "additionalProperties": false, "required": ["requestId"],
  "properties": {
    "requestId": { "type": "string" },
    "decision": { "enum": ["allow","allow_for_task","deny"],
                  "description": "Approvals: required. Questions: omit and give answers, or deny to decline." },
    "answers": { "type": "array", "maxItems": 20, "items": {
      "type": "object", "additionalProperties": false, "required": ["questionId"],
      "properties": { "questionId": { "type": "string" },
                      "optionIds": { "type": "array", "maxItems": 20, "items": { "type": "string" }, "default": [] },
                      "text": { "type": "string", "maxLength": 4000 } } } },
    "note": { "type": "string", "maxLength": 2000, "description": "Sent to the child with your decision." }
  }
}
```
Result: `{ "requestId", "taskId", "childThreadId", "kind": "approval|question",
"decision": "allow|allow_for_task|deny|answered", "next" }`.

- `allow_for_task` picks the provider's allow-for-session option, so the child isn't asked again for the
  same kind of action. A request that doesn't offer a decision returns `unsupported` with the ones it takes.
- A question takes one `answers` entry per question (known option IDs, one unless `multiSelect`, `text` only
  where `allowText`), or `decision: "deny"` to decline it. Anything else returns `refused`.
- Errors: `not_found` (not a request from the caller's children), `parent_not_active`, `outside_ceiling`
  (above the parent's own access, §5.2; the parent can still deny), and `invalid_state` (already answered,
  denied or expired).

### 2.4 Instructions given to every agent that holds the tools

Keep this under 2 KB, and generate it from the capability set. For example, leave out the delegation
lines at maximum depth.

```
## Mythra sub-agents
- To start a sub-agent, call mythra_delegate. It is the only way: when the user asks for a
  sub-agent, a helper or work in parallel, or asks you to spin up, spawn or delegate, call it
  once per sub-agent instead of doing the work yourself.
- Only `task` is required; it runs on your own provider and model. For another one, call
  mythra_delegate_targets first and set `target`.
- The child sees only `task`: include the goal, files, constraints, what "done" means, and how to report.
- Default mode is async. After delegating, continue other work and end your turn when none is left;
  completion wakes you. Do not poll mythra_task_status or sleep.
- Reviewers: access:"read-only". Writers in parallel: isolation:"worktree".
- Stop children you no longer need with mythra_task_cancel.
- Your children's approvals and questions come to you, never to Morgan. Answer each with
  mythra_request_answer before you end your turn; unanswered ones are denied.
```

**Every sub-agent goes through Mythra.** The providers' own sub-agent tools are off in every session
(CLAUDE-081, CODEX-006), children included: one started that way has no thread to open, steer or stop. A
few can't be turned off, such as a Claude Code skill marked `context: fork` (CLAUDE-082). Those show in
the conversation and in the Agents panel, marked as run by the provider itself, with nothing to open.
Cursor's can't be turned off either (CURSOR-025), and show the same way. It takes no instructions from
Mythra directly, so it gets this block and the guidance below from the `/mcp` server (CURSOR-018).

Children also get: `You are a sub-agent (depth N of M). Report with mythra_report when done.`

**Formatting.** Right after it, every session gets one more block, on every provider: what a reply can use
(bold, italics, `<u>` underline, `<mark>` highlight) and to use it sparingly. Its text never varies
(`FORMATTING` in `apps/engine/src/mcp/descriptions.ts`), so it never costs a prompt cache.

**Sub-agent guidance (M3.24, decisions/0008).** When `settings.subagentGuidance` isn't empty, a session
that can delegate (depth below the maximum: with the default of 1, every top-level thread) also gets a
separate block, on both providers:

```
## Sub-agent guidance
The user's standing guidance on which models to use as sub-agents (what the user says in this chat overrides it):
<the guidance, at most 2,000 characters; the block is trimmed to stay under 3,800 bytes>
```

A child at the maximum depth can't delegate, so it never gets it. The runner assembles it with the Relay
context and this section's block when it opens a session; the guidance is part of the session's reuse
key, so a change reaches each thread's next run (its session is reopened or resumed) and never a running
one.
Every agent, at any depth, also gets a few lines about `mythra_show` (decisions/0007, protocol.md §5.5a):
use it to explain or show work visually (a chart, diagram, page, or a screenshot it took), and don't
paste big HTML into the reply. How to write a page that fits the app is in the tool's description, which is
always loaded. One more line asks it to name files as code by their path from its working folder, which Mythra
turns into links (protocol.md §5.5d). An agent whose provider's own question tool can't be relied on is told to
ask with `mythra_ask` (protocol.md §6) instead.

---

## 3. Data model (engine SQLite, migration `00xx_delegation`)

The engine is the only writer. Every change goes through a command handled by the **parent's thread actor**,
in one transaction, following PLAN §2 persistence.

### 3.1 Threads (new columns)

| column | type | notes |
| --- | --- | --- |
| `parent_thread_id` | TEXT NULL FK threads | null for a top-level thread |
| `root_thread_id` | TEXT NOT NULL | equals `id` for a top-level thread |
| `relationship` | TEXT NULL | `delegated` for a `mythra_delegate` child. A sub-agent a provider ran itself has no thread: it's a tool item (§2.4) |
| `depth` | INTEGER NOT NULL DEFAULT 0 | parent depth + 1 |
| `origin_task_id` | TEXT NULL FK delegated_tasks | the task that created the thread |

There's an index on `(parent_thread_id)` and one on `(root_thread_id)`. Child threads are hidden from the
top-level sidebar list and shown nested under their parent instead.

A child thread is a **Task with one Attempt** in Mythra's domain model, with `kind = 'delegated'`. It has no
done criteria unless Morgan pins some later. Its runs produce **Receipts** like any other run. That's how
Mythra beats T3: a child's result comes with checks the engine ran itself.

### 3.2 `delegated_tasks`

| column | type | notes |
| --- | --- | --- |
| `id` | TEXT PK | `dlg_` + `hash(command_id)`: deterministic |
| `command_id` | TEXT UNIQUE | `hash(credentialId, clientRequestId ?? toolCallId, 'delegate')` |
| `parent_thread_id`, `parent_run_id` | TEXT NOT NULL | the run that called the tool |
| `child_thread_id` | TEXT NOT NULL | for a follow-up, the same child thread |
| `follow_up_of` | TEXT NULL FK delegated_tasks | set by `mythra_thread_send` to a finished child |
| `title`, `role` | TEXT | |
| `prompt_digest` | TEXT | the prompt is the child's first message; it's stored there, not here |
| `provider_id`, `model`, `effort`, `executed_model` | TEXT | `executed_model` is what the provider reported |
| `isolation` | TEXT | `shared` or `worktree` |
| `base_kind`, `base_ref` | TEXT NULL | `snapshot` or `head`, and the snapshot ref or commit |
| `checkout_path` | TEXT | the resolved real path |
| `access` | TEXT | the resolved permission mode (§5.2) |
| `ceiling_at_launch` | TEXT | the parent's mode at launch |
| `billing_source`, `billing_label` | TEXT | from the target adapter's auth detection |
| `launch_approval` | TEXT | `not_required`, `pending`, `approved` or `denied` |
| `status` | TEXT | see §3.4 |
| `stop_cause` | TEXT NULL | `tool_cancel`, `user_stop`, `cascade`, `parent_gone`, `engine_restart` or `launch_failed` |
| `result_source` | TEXT NULL | `report`, `last_message` or `failure` |
| `result_summary` | TEXT NULL | up to 64 KB inline; longer text goes to a digest-addressed blob, and `result_blob` holds the digest |
| `result_blob`, `report_json`, `receipt_id` | | `report_json` is the child's `mythra_report` |
| `wake_policy` | TEXT | `always` (async), or `when_idle` while a blocking wait is active |
| `delivery` | TEXT | `none`, `pending`, `claimed`, `delivered`, `acknowledged` or `disposed` |
| `wake_id` | TEXT NULL FK parent_wakes | the wake that claimed it |
| `created_at`, `started_at`, `ended_at` | TEXT | |

There's an index on `(parent_thread_id, status)` and one on `(child_thread_id)`.

### 3.3 `parent_wakes` (one open wake per parent thread at a time)

| column | type | notes |
| --- | --- | --- |
| `id` | TEXT PK | also the message ID of the wake message (pre-allocated) |
| `parent_thread_id` | TEXT | |
| `generation` | INTEGER | goes up by one for each wake on that thread |
| `task_ids` | TEXT (JSON) | |
| `request_ids` | TEXT (JSON) | child requests this wake carries (§4.5, §3.5). A wake is never held with requests in it. |
| `state` | TEXT | `planned`, `dispatched`, `accepted`, `delivery_unknown`, `superseded` or `held` |
| `run_id` | TEXT NULL | the parent run that carries it; null when it was steered into a run that already existed |
| `via` | TEXT | `steer` or `new_run` |

There's a unique partial index on `(parent_thread_id) WHERE state IN ('planned','dispatched')`. That index
**is** the one-open-wake rule.

### 3.4 Task status (pure reducer `reduceChildTask`, with table tests)

```
awaiting_launch_approval ──approve──▶ queued ──▶ starting ──▶ running ⇄ waiting_children
        │deny                            │           │          │  ⇅ blocked (question/approval pending)
        ▼                                ▼           ▼          ▼
   launch_denied                   failed (launch)  failed   completed | failed | cancelled | interrupted
```

- `waiting_children` means the child's own turn has ended but its delegated tasks are still active. It isn't
  terminal. The result is reported only once the child's subtree settles.
- `blocked` is shown while a child approval or question waits for the parent agent (§4.5).
- Terminal states are `completed`, `failed`, `cancelled`, `interrupted` and `launch_denied`. A follow-up
  creates a new task, so a terminal task never reopens.
- `awaiting_launch_approval` and `launch_denied` only happen when a project opts into
  `paidLaunch: confirm` (§5.4).

### 3.5 `child_requests` (a child's request routed to its parent agent, migration v4)

| column | type | notes |
| --- | --- | --- |
| `request_id` | TEXT PK FK requests | the request on the child thread |
| `parent_thread_id`, `child_thread_id`, `task_id` | TEXT FK | |
| `state` | TEXT | `pending` (in no wake yet), `claimed` (in a wake), `delivered` (a parent run has it), `closed` |
| `outcome` | TEXT NULL | `answered`, `denied` or `expired`; set exactly when `closed` |
| `reason` | TEXT NULL | why it was denied or expired |
| `wake_id` | TEXT NULL | the wake carrying it |
| `delivered_run_id` | TEXT NULL | the parent run it was delivered to; set whenever `delivered` |
| `deadline_at`, `created_at`, `closed_at` | TEXT | |

There's an index on `(parent_thread_id, state)` and one on `(child_thread_id, state)`. Like the wakes, it's
written only on the global lane. Each request is delivered to the parent at most once.

### 3.6 `agent_sends` (what each `mythra_thread_send` did, migration v23)

| column | type | notes |
| --- | --- | --- |
| `command_id` | TEXT PK | `sha256("send\0" + callerThreadId + "\0" + (clientRequestId ?? callId))` |
| `digest` | TEXT | of the thread and the message; another one is `idempotency_conflict` |
| `caller_thread_id`, `thread_id` | TEXT FK | |
| `delivery` | TEXT | `started`, `queued` or `steered` |
| `run_id` | TEXT | the turn, or the queue entry |
| `task_id` | TEXT NULL FK delegated_tasks | the follow-up task on a finished child |
| `steer_read` | INTEGER NULL | null until the provider's answer is known; read as "not confirmed" after a crash |
| `created_at` | TEXT | |

The row is written in the transaction that starts the run (with its task), queues the message, or records the steer
before it goes out, so there's never a send without its claim.

---

## 4. Delivering results to the parent

### 4.1 When a child settles

This all happens in the child's terminal transaction, which the child's actor sends to the parent's actor as
a command.

1. Set the task's `status`, `ended_at` and result. The result comes from, in order:
   1. the child's last `mythra_report` in this task's runs (`source = report`);
   2. the last non-empty assistant message (`last_message`);
   3. the failure text plus the last message before the failure (`failure`).
2. If `delivery` is `acknowledged` or `disposed`, stop here. Otherwise set `delivery = pending`.
3. **Plan the wake.** If the parent has no open wake (`planned` or `dispatched`), create one. Its task IDs are
   every `pending` task of this parent whose policy allows a wake now (§4.3). Those tasks become `claimed`,
   with `wake_id` set. If the parent already has an open wake, leave the task `pending`. The next generation
   picks it up.
4. Emit the effect `deliverWake(wakeId)` on the parent's effect lane.

### 4.2 Acknowledgement

The parent agent can read a terminal result itself, through `mythra_task_status`, a `mythra_delegate` call
in wait mode, or `mythra_thread_read` of the final message. When it does:

- the task becomes `acknowledged`;
- if the task is claimed by a wake still in `planned`, it's removed from that wake's `task_ids`;
- a wake left with no tasks becomes `superseded` and is never sent.

This is what stops "you already read it" duplicate wakes.

### 4.3 The `deliverWake` effect

Each provider gets the wake differently:

| Parent state | Claude (Agent SDK streaming session) | Codex (app-server) |
| --- | --- | --- |
| **Running**, and every claimed task has `wake_policy = always`, and the adapter's `capabilities.steer.midTurnSafe` is true | Push an `SDKUserMessage` onto the session's streaming input. The run continues; the agent reads it at its next model call (quirk CLAUDE-STEER-QUEUE, to be verified in M3.2: if it only lands after the turn, set `midTurnSafe=false`). | `turn/steer` with `expectedTurnId` set to the active turn. On `turnMismatch`, fall back to queuing. |
| **Running**, and not steerable (or a task is `when_idle`) | Queue the wake as the **head** of the parent's send queue, behind the active run and ahead of queued user messages | same |
| **Idle**, with the provider session alive | Start a new run on the parent: a user message on the same streaming session | `turn/start` on the parent's Codex thread |
| **Idle**, with the provider session closed | Open the session with `resume: <sessionId>`, then send as above. If resume fails, hold the wake (§4.6). | `thread/resume`, then `turn/start`. If that fails, hold. |
| Parent archived or deleted | Mark the wake `superseded` and its tasks `disposed` | same |

- A wake is an **ordinary send** under PLAN's execution rules, with states `queued → starting → running`
  and delivery recorded as never sent, accepted or delivery unknown.
- Its message has `author = engine` and `kind = delegated_completion`. The UI shows it as a compact
  "2 children finished" row, not as a user bubble.
- On the adapter's acceptance, through the steer acknowledgement or the run start reply:
  - the wake becomes `accepted` and its tasks `delivered`;
  - the planner runs again for any `pending` siblings, which become generation n+1.
- **A steer the provider refused** goes back to `planned` and out as a run once the turn ends. One it **never
  confirmed** may have arrived, so the wake is held (§4.6): only the user sends it again (I-D2).
- **A wake behind a held queue entry** waits for it, and goes out when that entry is run or removed.
- **The bound context** (account, model, permissions, checkout) is rechecked at dispatch, as for any queue.
  If it changed, the wake is held and shows on the parent's queue as held, as PLAN requires.
- A wake that would start a **new paid run** goes through the spending-limit check (M3.15). If new paid turns
  are paused, the wake is held and shows on the Desk.

### 4.4 Wake text (inline up to 16 KB in total)

```
<mythra_delegated_results>
Delegated task dlg_a1 "Review auth changes" [completed] in child thread thr_9 (codex · gpt-6.3, read-only):
<summary text, or the report rendered as Summary / Verified / Risks / Follow-ups>

Delegated task dlg_b2 "Write tests" [failed]: result too long to inline. Call mythra_task_status {"taskId":"dlg_b2"}.
</mythra_delegated_results>
```

Results are added in completion order while they fit in 16,000 bytes. The rest get the pointer line.

**Tool-result path (`mode: "wait"` or `waitMs`):**
- While the wait is active, `wake_policy = when_idle`. This stops a steer from racing the tool result.
- If the wait returns a terminal result, the task becomes `acknowledged`, and no wake follows.
- If the wait ends without a terminal result, a `finally` block sets `wake_policy = always` and re-runs
  the planner. That covers a timeout, a question or approval appearing, or the MCP request being aborted
  (HTTP disconnect or Stop).
- This finalizer must run even if the HTTP request is aborted. Hook it to the request's `AbortSignal`, and
  wrap the wait in `try/finally`.

### 4.5 Children's questions and approvals (decisions/0006)

A child's approvals and questions go to **its parent agent**, never to Morgan. They never appear on the
Desk, in notifications, in the shell's tray count or as approval cards ([lifecycle.md](lifecycle.md) R9).

- **Opening.** The request is created on the child thread as usual, so it stays in the child's transcript,
  with `routedTo = { kind: "parentAgent", parentThreadId }` ([protocol.md](protocol.md) Request). The task
  shows `blocked`. On the global lane the engine records a route (§3.5) with a deadline 10 minutes out,
  and plans a wake for the parent. A request whose parent can't take it now (archived, held, its last send
  unresolved, its last run failed) is denied at once.
- **Delivery, at most once,** through the parent's wake machinery (§4.3):
  - parent running and steerable: steered into the running turn;
  - parent running but not steerable: stays planned, and goes out as a new run when the turn ends;
  - parent idle: a new run (`origin: childWake`);
  - a TaskView the parent reads (`mythra_delegate` in wait mode, which returns as soon as the child is
    `blocked`, or `mythra_task_status`) lists it in `pending.requests`. That counts as delivered to the
    running turn and takes it out of a planned wake.

  Requests are **never held.** A wake that would be held (restart, changed context, spending limit, a hold
  on the parent) denies its requests and keeps only its results for Morgan.
- **The wake text** is a `<mythra_child_requests>` block. For each request it gives the ID, the child's
  title, task and thread; the action, title, command, cwd, paths and detail (cut to 4 KB), or the questions
  with their options; the decisions it accepts; and the first 300 characters of the child's brief. It ends:
  "Answer each now with mythra_request_answer, before you end your turn. Unanswered requests are denied when
  your turn ends, or at *deadline*."
- **Answering.** `mythra_request_answer` (§2.3) turns the decision into the `RequestAnswer` the UI would
  send, and claims it through `request.answer`, the UI's claim-once path. The principal is
  `agent:<parentThreadId>` with only the `answer` scope ([protocol.md](protocol.md) §6). The claim checks
  that:
  - the request is routed to the caller's thread. Otherwise `not_found`: a sibling, the child itself and
    any other thread can't see it;
  - the call comes from the parent's running turn (otherwise `parent_not_active`);
  - the answer is within the parent's ceiling (§5.2, otherwise `outside_ceiling`);
  - the request is still open (otherwise `invalid_state`; a second answer loses the claim).

  The child's transcript gets a notice: "The parent agent answered: allowed (“note”)".
- **Fail closed.** The engine denies the request (with the provider's deny option and the reason as
  feedback; a question gets "No answer: *reason*"), claimed as `engine`, with a notice in the child's
  transcript, when:
  - the parent run it was delivered to ends without answering it;
  - the parent's run fails, is stopped, interrupted or abandoned (every open request for that parent);
  - the parent is archived or held, or its last send is unresolved, so no run can take it;
  - the 10-minute deadline passes;
  - its wake would be held.

  If the request offers no deny option, the child's turn is stopped instead. Either way the child carries on
  or ends as its provider decides, and nothing waits for Morgan.
- **Morgan** can still open the child thread, see the request and who answered it, steer the child, or stop
  it. Top-level threads an agent launches (followups.md) are Morgan's threads: their requests stay with him.

### 4.6 Engine restart

- **On start-up,** running child runs become `interrupted` or `delivery unknown`, following M1.7. Tasks whose
  child run ended this way get `status = interrupted` and `stop_cause = engine_restart`, and their delivery
  becomes `pending`. A task whose run had ended just before the engine did takes that outcome. One whose
  run is queued again, because nothing had been sent, is `queued` with it.
- **No wake starts a run automatically after a restart.**
  - Open wakes become `held`: a `planned` one, and one that was being steered into the parent's turn, as
    it may not have arrived. Results no wake had claimed, the restart's own included, and follow-ups that
    had fired join it. So a parent has one held wake, and Deliver sends all of it.
  - The Desk shows one item per parent: "3 child results are waiting for *Parent title*", with
    **Deliver** (dispatch the wake now) and **Dismiss** (set the tasks to `disposed`).
  - A wake whose run had been created becomes `delivery_unknown`. That run says what became of it, and
    waits, was interrupted, or gets the standard retry choice like any other. It's never replayed
    silently, and what it carries is in no held wake.
- Children that were `queued` or `awaiting_launch_approval` stay that way, and the approval's request stays
  open. Morgan can approve them or stop them. One approved just before the engine died gets its run,
  which waits like the queued ones.
- **A child's request that was open when the engine stopped is never re-delivered.** The child's provider
  session died with the engine, so the request has already expired ([lifecycle.md](lifecycle.md) §10.4,
  I-R3). Recovery closes its route as `expired` before any wake is planned, so no wake carries it and
  nothing reaches the parent or Morgan. The task ends `interrupted` like any other.

---

## 5. Isolation, permissions, Stop and the paid-launch notice

### 5.1 Isolation

**`shared`** (the default):
- The child runs in the parent's checkout path.
- The parent's checkout lease (PLAN §2) becomes a **lease group**. The parent attempt holds the lease, and
  its shared children are members. That allows concurrent writes the parent coordinated itself. Any run
  outside the group is still refused. The lease check uses the resolved path, as PLAN requires.
- Snapshots taken at the parent's turn boundaries include the children's edits. The Receipt marks these
  diffs "includes edits by children: dlg_…". It can't attribute individual lines, and doesn't pretend to.

**`worktree`:**
- A managed worktree is created through `packages/git`, using PLAN §2's setup-command contract, short
  Windows paths and the disk budget.
- `base: "snapshot"` is the default. The engine takes a snapshot of the parent's checkout (temporary
  index plus private ref) at call time, and checks the worktree out at that tree, so **uncommitted edits
  come along**. Ignored files stay out.
- `base: "head"` uses the parent's `HEAD` commit.
- The child's Attempt is pinned to that base. Its Receipt diffs against it.
- The worktree is never deleted automatically while the child thread exists. Cleanup follows PLAN's
  retention inventory.

**A non-Git project** allows only `shared`. A `worktree` request fails with `isolation_unavailable`.
So it does in a repository without a commit, which has nothing to make a worktree from (GIT-019).

### 5.2 Permission ceiling

The ladder, narrowest first: `read-only` 0 < `ask` 1 < `auto-edits` 2 < `full` 3.

`resolveChildAccess(parentMode, requested, targetSupportedModes)` is a pure function with table tests:

1. `requested` is `inherit` or missing, which is the default (decisions/0006): use the parent's mode, so a
   parent on full access gets full-access children. If the target doesn't support it, step down to the
   broadest supported mode at or below it. If there's none, refuse with `access_unsupported`: falling back
   to `ask` could exceed a read-only parent.
2. An explicit `requested` above the parent's mode is refused with `access_escalation_denied`.
3. An explicit `requested` that the target doesn't support is refused with `access_unsupported`, listing the
   supported modes.
4. Provider options that set the agent's own mode (Codex `sandbox` or `approval_policy` overrides, Claude
   `permissionMode` or `bypassPermissions`) can't be passed through `target`. Only the engine maps `access`
   to them.

**How `read-only` is enforced:**
- **Codex:** `sandbox: read-only`, `approval_policy: never`.
- **Claude:** `permissionMode: "default"`, with `canUseTool` that **denies** `Edit`, `Write`,
  `NotebookEdit` and any `Bash` not on the read-only allowlist. It fails closed: an unknown tool is denied.
  Quirk CLAUDE-READONLY.

**The ceiling holds for the whole subtree.**
- `ceiling_at_launch` is stored on the task, and each grandchild resolves against its own parent's mode at
  launch.
- If Morgan later raises a child's mode above its parent's, that's his decision. The parent agent then
  loses control of that child: `mythra_thread_send` and `mythra_task_cancel` return `outside_ceiling`, and
  it can only deny the child's requests. Morgan's Stop still cascades.

**Answering a child's approval** (decisions/0006 §3). The parent may only allow what it could do itself.
`parentMayAllow(parent, child, action, decision)` and `answerRefusal` in `delegation/access.ts` are pure,
with table tests:
- Denying, and answering a question, grant nothing, so they're always allowed.
- A read-only parent can only deny.
- A child Morgan raised above the parent can only be denied by it.
- `outsideCheckout` needs a parent on full access.
- `allow_for_task` (the provider's allow-for-session option) needs at least `auto-edits`. A parent in "Ask
  first" may allow one request at a time (Morgan, 2026-12-19).
- An option whose meaning is unknown is judged as `allow_for_task`.

The parent's level is the narrower of its credential's ceiling and its run's current mode. The tool checks
it first, for a clear `outside_ceiling`, and the claim in `request.answer` checks it again (`FORBIDDEN`).

### 5.3 Cancel, Stop and archiving

**`mythra_task_cancel(taskId)`:**
1. Load the subtree (the child thread and its active descendant tasks).
2. **Check the ceiling on every node first.** If any fails, refuse the whole call and change nothing.
3. In one parent-actor transaction, set the task's `delivery = disposed` and `stop_cause = tool_cancel`, and
   emit a stop effect for each node.
4. Each child actor latches the stop (PLAN: "Stop is latched during startup"), interrupts its active run,
   holds its queue, cancels its own pending launch approvals and releases its lease membership.
5. Each node's terminal result is still recorded, so the history is complete. The cancelling parent gets **no
   wake** for it.

**Stop on the parent** is the user's Stop or the tray's "stop running work":
1. Latch the stop on the parent, and interrupt its run with the queue held.
2. Walk the tree depth-first. For every active descendant, apply the same steps as a cancel, but with
   `stop_cause = cascade` (or `user_stop` for the node that was pressed). Pending launches become
   `launch_denied`.
3. The stop effects go on the **control lane**, so a hung provider call can't delay them (PLAN §2).
4. The parent's next run gets a short engine preface: "Your Stop interrupted: dlg_a1 (Review auth),
   dlg_b2 (Write tests). Their partial results are readable with mythra_task_status." Then the parent knows
   what happened without a wake.

**Stop on a child** (Morgan pressing Stop inside the child thread) stops that child's subtree. The parent
**is** woken with `interrupted`, so it doesn't wait forever.

**Archiving or deleting the parent** is refused while any descendant task is active. The error offers
"Stop children and archive".

**An interrupt aimed at a child thread through any agent path** is routed to `mythra_task_cancel`. No tool
interrupts a child directly.

### 5.4 Cost and scope notice before a paid launch

A launch is **paid** when the target's billing source is `api_key` or `unknown`. A subscription launch isn't
paid, but still shows the notice without blocking.

| Setting (engine, per project, overridable) | Default | Behavior |
| --- | --- | --- |
| `delegation.paidLaunch` | `notify` | `notify` (decisions/0006 §5): launch immediately and show the notice card. `confirm` (opt-in per project): the task starts as `awaiting_launch_approval` and creates a launch request for Morgan. |

- **Subscription targets** always launch immediately and show a non-blocking notice card.
- **Ambiguous billing** (a subscription with an overriding API key source, per PLAN §2) is **refused** with
  `billing_ambiguous`. It never launches.
- **If spending limits pause new paid turns** (M3.15), the launch is refused with `spending_limit` and the
  budget that tripped. Spending limits are Morgan's control over cost; by default nothing else asks him.

**The notice card (and, under `confirm`, the launch request) show:**
- the provider, model and effort, and the billing label (for example "Anthropic API key from
  ANTHROPIC_API_KEY", "ChatGPT Pro subscription");
- the price hint from the pricing table, and headroom on today's, this month's and this thread's budgets;
- the isolation, checkout path and base (with "includes uncommitted edits" when it does);
- the access mode, depth (`1 of 1`) and the parent run;
- the first 300 characters of the task, with "show all".

**Approving (only under the opt-in `confirm`):**
- It's a privileged action, so it happens in the UI, on the Desk or in the parent thread, never through a
  tool.
- "Approve all from this run" approves every pending launch from the same parent run in one click.
- A launch approval is a request like any other (PLAN: each request can be claimed once, atomically).

**Under `confirm`, `mythra_delegate` itself returns at once,** with `status: awaiting_launch_approval` and a `next` that says:
"Morgan must approve this paid launch. Completion or denial wakes this thread. End your turn if nothing
else is left." In wait mode, a pending approval ends the wait immediately. A denial delivers
`launch_denied` through the normal wake.

---

## 6. Limits

These are engine settings with defaults. They're enforced in the engine, never only in the prompt. Depth, active
children per thread and launches per run can be set per project: the user's own choice wins, and
`.mythra/project.json` alone can only make them stricter (decisions/0018).

| Limit | Default | Enforcement |
| --- | --- | --- |
| Maximum depth (top level is 0) | 1 (decisions/0008: one level, like T3 Code) | A child at depth ≥ max gets a credential without `delegate`. Its tool list leaves out `mythra_delegate` and `mythra_delegate_targets`, and its instructions say it can't delegate. A call that still arrives fails with `depth_limit`. |
| Sub-agents at work per parent thread | 6 | `settings.subagentsAtOnce.perThread`, any whole number or no limit; a project's `maxActiveChildren` can lower it. More are `queued` (below). |
| Sub-agents at work on the computer | 12 | `settings.subagentsAtOnce.machine`, any whole number or no limit. More are `queued` (below). |
| Launches per parent run | 50 | Includes follow-ups. Catches delegation loops. `run_launch_limit`. |
| Launch pacing per provider account | AIMD | Like T3's `DelegateLaunches`. A 429, overloaded or rate-limit error halves the window (minimum 1); each success adds 1, up to 24 recent launches in 30 s. It gates the start only. |
| `task` size | 120,000 characters | Schema. |
| Blocking wait | 45 s maximum, 30 s default | Schema, plus a clamp. |
| Tool response size | 30 KB (`thread_read`), 16 KB summary per TaskView | The handler truncates and sets `truncated`. |
| Worktree children | the user's disk budget (off by default; product.md §2.8) | `disk_budget`, before anything is created, when the worktree would go over it. The error says how much is used and suggests `isolation:"shared"`. |

**The queue** (I6, decisions/0022; `delegation/slots.ts`). A sub-agent's run needs a slot to start, whatever started
it: the first run, a follow-up task, a queued message.

- Without a slot it stays `queued` with `waitingFor: "agentSlot"`. It starts by itself, oldest first, when another
  ends or a limit is raised. One that only its own thread's limit holds back doesn't hold back other threads'.
- **Nothing at work is ever stopped for a limit**, lowering one included, and nothing waiting is dropped. Stop and
  cancel take a run out of the queue.
- The parent is told: the TaskView has `waitsFor: { limit: "thread" | "machine", most }`, and `next` says it starts
  by itself and not to start it again. A `mode: "wait"` call times out as for any task that isn't done.
- The user sees it too: the `ChildTask` has `waitsForSlot`, the limit that holds it back (schema v22). It's gone once
  the run has a slot, is stopped, or waits for something else, a restart included.
- A run waiting for something else (the checkout, a provider) keeps no slot. A message the user sends in a
  sub-agent's thread starts at once, and counts.
- A thread an agent launched (followups.md) is no sub-agent; its own sub-agents count on the computer.
- **Defaults.** 6 a thread is what one agent could have before, and about what a person can follow. 12 on the
  computer is two such threads: each sub-agent is a provider process of its own, with a few hundred MB, and all of
  them draw on the same plan's limits. Launches per run went from 12 to 50, as more of them wait instead of being refused.
- The table is in memory. After a restart nothing is at work, and what was queued waits for the user (§4.6). A
  change to a project's own limit counts from the next time a slot is given out.
- Sub-agents a provider runs by itself aren't Mythra's to queue (quirks CLAUDE-082, CURSOR-025).

---

## 7. UI requirements (M3.12)

1. **Sidebar.**
   - Child threads are nested under their parent, collapsed by default, with a count badge ("3 children,
     1 running"). Never as top-level rows.
   - Sub-agents a provider ran itself don't appear in the sidebar. They're a line in the conversation and
     a row in the Agents panel (§2.4).
2. **The roster in the parent thread.** A sticky strip at the top of the parent timeline, shown while any
   task exists. One chip per task shows:
   - the title, and the provider and model (executed model on hover);
   - a **status**, using the engine's status and never a timer;
   - the elapsed time;
   - the isolation (shared or worktree), access, and billing badge;
   - a badge while the child waits on the parent agent's answer to its request (§4.5);
   - a Receipt verdict once the task has one.
   Chip actions: **Open**, **Stop**, and **Approve launch** when a project that opted into `confirm` has a
   launch pending.
3. **The timeline item.** At the point of the `mythra_delegate` call, a compact row reads "Delegated *title*
   to codex · gpt-6.3", with an expandable brief. Wakes show as a "2 children finished" row that expands to
   the inlined results.
4. **Opening a child.** Opens in the right panel by default; `Ctrl`-click opens it in the main view. The
   child view shows:
   - a breadcrumb (`Parent › Child`) and a "Delegated by *parent* at depth N" banner with the brief;
   - the full timeline, Work log, diff and Receipt;
   - **its own composer**: Morgan can steer, queue or Stop the child directly.
5. **Approvals and questions from children** go to the parent agent (§4.5). There's no approval card for
   Morgan, no Desk entry and no notification. The child's timeline shows the request and who answered it
   (the parent agent, or Mythra with the reason it denied). The parent's timeline shows the wake row.
6. **The paid-launch notice:** a card in the parent timeline. Under the opt-in `confirm`, also a Desk item
   and "Approve all from this run" (§5.4).
7. **Stop affordances.**
   - The parent's Stop button says "Stop (and 3 children)" when children are active.
   - Archive is disabled with a reason, with "Stop children and archive" offered.
8. **The parent's status** shows "Waiting on 2 children" when its turn ended and tasks are active. This is a
   thread status reported by the engine (`waiting_children`), not something the UI infers.
9. **The phone view** shows the roster and Stop. No composer for children is
   needed there in 2.0.
10. **Accessibility.** Status changes of tasks are announced politely, and every action is reachable by
    keyboard (`j/k` on the roster).

---

## 8. Failure cases

| # | Case | Behavior |
| --- | --- | --- |
| F1 | Target provider not installed, signed out, or the model is unknown | `target_unavailable` with the reason, and the next call to make (`mythra_delegate_targets`). No task row. |
| F2 | Ambiguous billing | `billing_ambiguous`. No task row. |
| F3 | Escalation, or an unsupported explicit mode | `access_escalation_denied` or `access_unsupported`. No task row. |
| F4 | Depth or run-launch limit | `depth_limit` or `run_launch_limit`, with current counts. Too many at once is no error: they wait (§6). |
| F5 | Called with no active run owned by this session (a stale session, or after the turn ended) | `parent_not_active`. |
| F6 | Token unknown, revoked or expired | HTTP 401. The provider shows a tool error, and nothing changes. |
| F7 | Same `clientRequestId` retried | Returns the same task, launch, follow-up or send, found by its deterministic `command_id`. Nothing is done again. |
| F8 | Same `clientRequestId` with a different payload | `idempotency_conflict`, following PLAN's protocol rule. |
| F9 | Worktree creation fails (path too long, setup command fails) | The task becomes `failed` with `stop_cause = launch_failed`, and the wake delivers the error. The worktree is cleaned up if nothing was written. |
| F10 | Non-Git project with `worktree` | `isolation_unavailable`. |
| F11 | The child's provider fails to start, or exits early | The child run fails. The task is `failed`, its result is the failure text, and the wake is delivered. |
| F12 | The child completes before the start reply (PLAN's execution rule) | The reducer accepts the terminal state from `starting`. Covered by a table test. |
| F13 | The parent finishes while children are still running | The parent's status becomes `waiting_children`, and the wakes start new parent runs later. |
| F14 | A wake can't be dispatched: parent session can't resume, its provider or account is gone, context changed, spending paused | The wake is `held`, with a Desk item offering Deliver or Dismiss. Results stay readable. |
| F15 | The engine crashes after dispatching a wake | The wake becomes `delivery_unknown`, with the standard retry choice. Never a silent replay. |
| F16 | The engine restarts with children running | See §4.6. |
| F17 | Stop arrives during launch (`starting`, before the provider replies) | Stop is latched. The run is interrupted as soon as it starts, and the task ends `interrupted`. |
| F18 | Cancelling a task that already finished | Returns its terminal status and keeps its result. Nothing is stopped. |
| F19 | Morgan raised a child above the parent's ceiling | Send and cancel from the parent agent return `outside_ceiling`. Morgan's Stop still cascades. |
| F20 | Child sends to its parent, or to anything outside its subtree | `outside_subtree`. Children report through their result. |
| F21 | Result larger than 64 KB | It's stored as a blob. The TaskView and wake are truncated, with `truncated: true`. `mythra_thread_read` pages through the rest. |
| F22 | Rate limits (429s) while launching several children | The AIMD pacer holds them as `queued`. They're never failed just for pacing. |
| F23 | Spending limit reached while a paid child is running | The running turn finishes (PLAN pauses *new* paid turns). The child's next turn and any new paid launch are refused or held. |
| F24 | Parent archived or deleted while results are pending | Refused while children are active. If it happens anyway (data repair), the tasks are `disposed`. |
| F25 | Two identical calls without `clientRequestId` in parallel | Both launch, with distinct `toolCallId`s and distinct tasks. The tool description tells agents to set `clientRequestId` for retries. |
| F26 | Child edits in a shared checkout conflict with the parent's | Not prevented. It's a lease group by design. The Receipt flags "edited by children" and shows the cumulative diff. |
| F27 | Disk full | New dispatches stop (PLAN §2), and `mythra_delegate` returns `disk_full`. |
| F28 | The parent agent doesn't answer a child's request before its turn ends, or within 10 minutes | The engine denies it with the reason, and the child's transcript says so (§4.5). |
| F29 | The parent is stopped, archived or held, or its run fails, while a child's request is open | Denied. When the stop cascades and ends the child's turn first, the request expires with it. Never sent to Morgan. |
| F30 | A sibling, the child itself or another thread tries to answer | `not_found`. Only the parent's running turn can answer. |
| F31 | The parent tries to allow above its own access | `outside_ceiling`. It can still deny. |
| F32 | The engine restarts with a child's request open | It expired with the child's session. The route closes and nothing is re-delivered (§4.6). |

---

## 9. Tests

All tests use the scripted fake provider (M1.6) unless marked live. The target is under 8 s for the whole set,
which fits PLAN's 90 s budget.

**Pure (table tests)**
1. `reduceChildTask`: every allowed transition, completion arriving before the start reply, and that no
   terminal state reopens.
2. `resolveChildAccess`: inherit, step down, explicit escalation, unsupported explicit mode, read-only on each
   provider.
3. Delivery planner:
   - pending tasks are claimed into one wake;
   - a second wake waits until the first is accepted;
   - acknowledgement removes a task from a planned wake;
   - an empty wake becomes superseded.
4. Wake text: the 16 KB inline budget, completion order, pointer lines, and the report rendering.
5. Limits: depth, fan-out, launches per run, and the engine-wide queue.

**Engine (fake provider, temporary SQLite)**

6. An async delegate to an idle parent: the child completes, the wake starts a new parent run, the tasks
   become `delivered`.
7. A delegate while the parent is running on a steerable fake: the wake is steered in, and no new run
   appears.
8. A non-steerable fake: the wake is queued as the head of the queue, ahead of a queued user message.
9. Wait mode returns the terminal result inline: the task is `acknowledged`, and no wake follows.
10. Wait mode times out: the wake is upgraded, and it arrives later. The same happens when the MCP request
    is aborted mid-wait.
11. `mythra_task_status` reads the result before the wake dispatches: the wake is superseded, and no
    duplicate appears.
12. Idempotency: the same `clientRequestId` gives the same task; a different payload gives
    `idempotency_conflict`. A retried send that steered, queued or started a run delivers once and returns the same
    result (`apps/engine/src/mcp/send-retry.test.ts`).
13. Cascading Stop across three levels:
    - every descendant is interrupted, and their queues are held;
    - nothing wakes the stopped parent;
    - the next parent run carries the Stop preface.
14. `mythra_task_cancel` where one subtree node is outside the ceiling: nothing at all is stopped.
15. Stop latched during `starting`: the child ends `interrupted`.
16. Restart recovery:
    - an engine crash with a running child and a dispatched wake;
    - after restart, the child is `interrupted`, the wake is `delivery_unknown`, and a held Desk item exists;
    - no run starts automatically.
17. Paid launch: by default (`notify`) an `api_key` target launches at once with no request. With the
    opt-in `confirm` it gives `awaiting_launch_approval` and a launch request; approving launches it, and
    denying delivers `launch_denied`. `billing_ambiguous` is refused.
18. Spending-limit refusal of a launch and of a wake-driven paid run.
19. Archiving the parent with active children is refused.
20. A child at maximum depth: its credential lacks `delegate`, its `tools/list` leaves the tools out, and a
    forced call returns `depth_limit`.

**Credential and MCP**

21. The token is stored only as a hash, it's revoked when the session closes, and another thread's token
    can't act on this thread (401 or `parent_not_active`).
22. Schema fixtures: each tool's advertised JSON Schema matches the protocol fixture (PLAN: provider-event
    changes come with a fixture).

**Child requests (decisions/0006, `apps/engine/src/mcp/child-requests.test.ts`)**

28. A child's approval is steered into the running parent with the command, and never reaches the Desk or
    the "needs you" activity. The parent's allow lets the child go on; the claim is `agent:<parent>`, and
    a second answer is refused.
29. Wait mode returns a blocked child with `pending.requests`; the parent denies with a note, and answers a
    question (an unknown option is refused).
30. A read-only parent can't allow (`outside_ceiling`) but can deny; a sibling's or the child's own token
    gets `not_found`.
31. Fail closed: the parent's turn ends without answering; the parent is stopped; the deadline passes.
32. Restart: the request expires, its route closes, and nothing is re-delivered.
33. A full-access parent's child inherits full access. `parentMayAllow` has its own table test.

**Git (temporary repos, `packages/git`)**

23. A worktree child with `base: snapshot` contains the parent's uncommitted and untracked edits, but no
    ignored files. `base: head` doesn't contain them.
24. Lease group: a shared child may write while the parent holds the lease, and an unrelated thread in the
    same resolved path (through a junction) is refused.

**Provider replay (recorded and scrubbed)**

25. Claude parent delegating to a Codex child, and Codex parent delegating to a Claude child: the
    `mcp_servers` and `mcpServers` injection, the tool call, and the wake as a steer or a new turn
    (`turn/steer`, streaming input).
26. Claude `read-only` child: the Edit and Write tools are denied by `canUseTool` (quirk CLAUDE-READONLY
    fixture).

**Live, opt-in and paid (`pnpm test:live`)**

27. "Have two Opus agents review this and a GPT agent write the tests" on a toy repo. Checks: three
    children, two read-only and one in a worktree; the results come back; Stop cascades.

---

## 10. Implementation map

| Piece | Location | Plan item |
| --- | --- | --- |
| Zod schemas, error codes, TaskView | `packages/protocol/src/mcp/delegation.ts` | M3.11 |
| The task's states (`reduceChildTask`) and the wake that carries results (`planWake`) | `packages/core/src/lifecycle/{child-task,wake}.ts` | M3.11 |
| Access, limits and the project's policy | `packages/core/src/delegation/{access,profile,targets}.ts` | M3.11 |
| The tools' engine side; launching, sending, settling and cancelling, wakes, restart recovery | `packages/core/src/delegation/{agent,launch,send,settle,wakes,recover}.ts` | M3.11 |
| Credential registry, `/mcp` routing, tool descriptions | `apps/engine/src/mcp/{registry,endpoint,tools,descriptions}.ts` | M3.5 and M3.11 |
| Adapter capabilities `steer.midTurnSafe` and read-only mapping | `packages/provider-claude` and `packages/provider-codex` | M3.2 and M2.2 |
| Launch pacing (§8, F22) | not built | M3.11 |
| Roster, nesting, notice card, child view | `apps/web/src/agents/`, `apps/web/src/frame/AgentsPanel.tsx` | M3.12 |
| Child requests: routes, delivery, answer, fail-closed | `packages/core/src/delegation/{child-requests,request-views,answer,access}.ts`, `apps/engine/src/mcp/tools.ts` | decisions/0006 |

M3.11 is large for one agent session. Split it as: (a) schemas, reducer and planner with their tests;
(b) the tools, credential and launch; (c) delivery and wakes; (d) Stop, cancel and restart recovery.

---

## 11. Changes this spec asks of PLAN.md (for Morgan or the coordinator)

1. **Add `mythra_delegate_targets`** to M3.11's tool list. Without it, an agent can't discover provider IDs,
   models or billing sources, and T3 needs its equivalent `orchestrator_capabilities` for the same reason.
   It's read-only, so there's no feature-budget concern.
2. **Delegation to the other machine** (T3's "linked environment" children). PLAN §1 calls "delegation across
   machines" table stakes, but no milestone builds it. `delegated_tasks` can take a `remote_engine_id`
   column later without a redesign. **Decision needed:** add it after M6, or list it as cut in the release
   notes.
