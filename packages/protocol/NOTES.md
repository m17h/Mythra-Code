# @mythra/protocol: reading choices

Where `docs/spec/protocol.md` is silent, ambiguous or at odds with `lifecycle.md` / `subagents.md`, this
package picked the reading below. The spec docs were not edited; fold these back in when they are next
touched.

## Versioning

- `PROTOCOL_VERSION = 1`. There is no version 0, so `SUPPORTED_PROTOCOLS` is `[1]` until the first bump,
  and `/health` advertises `[1]` rather than `[N-1, N]`.
- The spec's `downgrade/N-1.ts` is `src/downgrade/v<N-1>.ts`, registered in `VERSION_ADAPTERS`. None
  exists yet. `fixtures.test.ts` already checks that every older supported version has
  `fixtures/v<N-1>/` and that its method params parse after `upgradeParams`; it has nothing to run
  until N is bumped.

## Strictness

- Schemas are strict about enum values and entity types (the engine's rule: `INVALID_PARAMS`). The
  spec also says clients render unknown enum members with a fallback, and additive members don't bump
  N. That tolerance isn't here: `packages/client` has to provide it (for example, by not failing a
  whole snapshot on one unknown value). **Gap:** decide this before the first additive change ships.
- Unknown object fields are stripped (Zod's default), which matches "receivers ignore them".
- Records keyed by `ProviderId` (`Settings.providers`, `UsageSummary.byProvider`,
  `RelayStatus.agents`) are partial. A TypeScript `Record<ProviderId, …>` would require every
  provider and break when `acp:<agent>` is added in 2.1 (an additive change).
- Git trees, heads and commits are validated as lowercase 40- or 64-hex object ids, and digests as
  sha256 hex. ID bodies are `[0-9A-Za-z]{1,64}`, not strict ULIDs, because `dlg_` ids are hashes
  (subagents.md §3.2).

## Methods

- **Stream commands** (`terminal.input`, `terminal.resize`): §1.2 says every client message is a request
  with an `id`, so they're requests that get `{}` back.
- **`checks.save`** `req*`: modeled as `expectRev: "reqWithCheckId"`, required only when `checkId` is
  given. Creating a check takes no `expectRev`.
- **Targets that aren't the first id in args:** `turn.resolve` targets the thread (args hold only
  `turnId`), and `attempt.tryAnother` targets the task (args hold `sourceThreadId`). Both follow the
  table.
- **Scopes:** every query is `view` (§2: "view = queries and subscriptions"). Host actions have no
  scope column, so they're `host`, which is never granted to a device.
- **Errors:** `INVALID_PARAMS.details` is the Zod issues array. `ERROR_CODES` gives a default
  `retryable`. `INTERNAL` defaults to true, and the engine sets false once a receipt exists.
  `UPSTREAM_FAILED` defaults to false, and the engine sets it from the HTTP status.

## Subscriptions

- **`EntityRef.id` for entities without their own `id`:** `engine` → hostId, `runConfig` → projectId,
  `draft` → threadId, `providerLimit` → `<provider>:<window>`, `providerCredits` → provider, and the
  singletons `settings`, `usageSummary`, `relayStatus` and `diskUsage` (M4.6) → hostId.
  `usageHistoryStatus` (M3.35) is published as `usageHistory`; the client keeps every singleton under
  one key whatever its id.
- **`usage.history`** answers with the client's tolerant parse like any query, so a newer engine's
  `groupBy` or `record` value reads as `"unknown"`; the web treats an unknown grouping like `day`.
- **`TopicSnapshot`** has no tag, so it's an untagged union. When the topic is known, use
  `snapshotSchemaFor(topic)`.
- **Gap:** `OutputInfo` has no entity type, so the `output` topic can't upsert it when `size` or
  `ended` changes. Clients get the size from `output` ops and the end from the source's
  `runSession`/`terminal`/`checkRun` upsert.

## `/mcp` delegation tools (`@mythra/protocol/mcp`)

- **Location and export:** `src/mcp/delegation.ts`, as subagents.md §10 says. It's exported from the
  `./mcp` subpath, not the root, because it isn't part of the client protocol.
- **Billing:** `billing.source` adds `cloud` to subagents.md's `subscription|api_key|unknown`, so
  mapping from `Billing` loses nothing.
- **`report`:** the TaskView example has no `notVerified`, so the field is optional there (the
  protocol's `AgentReport` requires it).
- **Cancel result:** `mythra_task_cancel` can also return `launch_denied`, for cancelling a launch
  that's still awaiting approval (lifecycle.md C8).
- **Unspecified shapes:** `mythra_thread_send.runId` is a string, because the spec doesn't say what it
  is when the send was queued. `mythra_thread_read`'s `thread.status`, `items[].role` and
  `items[].type` are free strings.
- **Not included:** the `mythra_report` input and the Run/checks agent tools, which belong to M3.5 and
  aren't specified in subagents.md.
