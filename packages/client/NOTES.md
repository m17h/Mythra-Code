# @mythra/client: reading choices

Where `docs/spec/protocol.md` leaves the client's side open, this package picked the reading below.
The engine (and `test-support`'s fake) must match it. Fold these into the spec when it's next touched.

## Subscriptions

- **Delta numbering.** A new `subId` numbers its batches from 1. In `catchUp` mode the returned
  `deltas` carry the new `subId` and `n = 1..k`, and live deltas continue at `k + 1`. After
  `sub.resnapshot` the next batch may have any `n`; it becomes the new baseline.
- **Gap.** A batch with `n > last + 1` makes the client close that `subId` and open the topic again
  **without** `since`, so it gets a fresh snapshot. A batch with `n <= last` is ignored.
- **`remove`** means "left this topic". An entity shared by two open topics (a thread in both its
  `task` and `thread` topics) stays until no topic holds it.
- **Snapshots replace.** A snapshot or resnapshot replaces everything its topic held, including
  older items paged in with `thread.items`; paging starts over from the snapshot's `itemsHasMore`.
- **Singletons** (`engine`, `settings`, `usageSummary`, `relayStatus`) are stored under the key `_`,
  whatever `ref.id` the engine sends, since one connection talks to one engine.
- **`sub.closed`** drops the topic's data, and the topic isn't reopened on reconnect.
- A topic released by its last consumer closes after `subscriptionGraceMs` (1 s by default), so a
  quick unmount/remount doesn't resnapshot.
- **Deltas can wait a moment.** `schedule` (an option of `connect`) says how long. The batches that
  arrive meanwhile are applied in order, as one change of the store, so a burst costs the UI one
  render. Whatever arrives after them (an answer, a resnapshot, a closed topic) is applied after
  them, and a command takes its revision after them too. By default nothing waits; the web app waits
  for the next frame.
- **Items have no table by id.** `threadItems` has each thread's items, oldest first, and
  `selectItem(state, threadId, id)` finds one. A table of 10,000 items was copied for every bit of text
  that streamed in.

## Commands

- **expectRev.** `req` commands take it from the store (or from a newer `revs` entry of an earlier
  command result) when the caller doesn't pass one, and fail locally with `EXPECT_REV_UNKNOWN`
  when neither is known. `opt` commands send one only when the caller passes it, because a guess
  can turn a harmless edit into a `REVISION_CONFLICT`.
- **Retries.** Only a call cut off by a dropped connection is re-sent, on the next `ready`, with the
  same params (so the same `cmd.id`). A stored receipt (`duplicate: true`) is the result. Engine
  errors are never retried by the client, `retryable` or not; stream commands are never re-sent.
- A result that doesn't parse, even tolerantly, is returned as received and logged: the command
  happened, and failing it would invite a blind retry.

## Tolerance (protocol NOTES.md "Strictness" gap)

- Payloads are parsed strictly. Each issue that is only an unknown enum value or an unknown
  discriminator is replaced by the string `"unknown"` at that path, and logged once per payload
  kind, path and value. Any other issue fails that payload: a snapshot sets the topic to `error`
  and keeps the last good data, and an upsert is skipped.
- Upserts and removes of an unknown entity type, and unknown op kinds, are skipped and logged once.
- Store types are `Lenient<T>`: every literal union also admits `"unknown"`, so the UI has to
  render a fallback.

## Versions

- `hello` offers `CLIENT_PROTOCOLS` ([N, N−1]). While N = 1 there is no client-side adapter. When
  N is bumped, a client talking to an N−1 engine needs one (the reverse of `downgrade/`).
- `versionMismatch` and `unauthorized` are final: no reconnect loop. `reconnect()` tries again
  (with a fresh ticket from `auth()`). Close codes 4003, 4001 and 4010 end the same way.
