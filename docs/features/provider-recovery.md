# Recovering interrupted conversations

If the conversation view reloads while the desktop app and a provider are still running, Mythra Code tries to reconnect automatically. Give it a moment before sending the same prompt again. Reconnecting does not resend your prompt, rerun a command or approve a request for you.

## When the window closes or crashes

**Reload interface** replaces the local desktop view. **Run in background** releases that view until you use the status icon to return. Both commands are in the command palette. The second requires the status icon and **Keep running when I close the window**. Save open panels first. A confirmation or approval still needs your answer if it arrives while the desktop is hidden.

With **Keep running when I close the window** enabled, closing the window hides it. The selected conversation can still receive unread results and notifications while the window is hidden. On macOS 14 and later the desktop requests background scheduling for the main window. Sleep and OS resource limits can still pause work.

When macOS or Windows reports that the main renderer process exited, Mythra Code can request up to two reloads in two minutes. The app leaves a slow window alone. It respects pending close and quit decisions. If the entire Windows browser process exits, restart the desktop app. Unsaved edits held only in the window can be lost. Workflows can pause or end during a reload.

## If the Codex CLI exits

Once the desktop host confirms that the process stopped, it waits 1.5 seconds and can start a replacement even if the window is reloading. It skips a deliberate shutdown or an already replaced process. If the CLI stops again within a minute of an automatic restart attempt, check the runtime in **Settings**. Automatic recovery never resends a prompt or command.

A new process cannot continue an interrupted turn. When Mythra can identify the lost turn, it marks the run as failed, expires its outstanding approvals and keeps queued follow-ups on hold. Review the saved conversation and any file changes before retrying. If the host cannot confirm the old process stopped, it keeps that work assigned to the original process.

## What comes back

- **Claude and Cursor** can restore missed output, including the end of a run, from a short history kept in the desktop process. The app also checks the live process for outstanding questions and approvals. Requests you already answered should stay closed.
- **Codex** can reconnect known conversations to a running turn, recover unanswered requests and report whether a run finished, failed or stopped while the window was reconnecting. Mythra reads recent history from the original runtime when the latest turn matches. The provider can omit intermediate items from its summary. Open the conversation for more history. This also applies to OpenRouter and LM Studio conversations that use the Codex runtime.
- **Background conversations** can recover without being opened. Viewing a conversation locally or from a paired computer waits for any recovery already under way for that conversation.

## Queues and checkpoints

A text follow-up queued behind a running turn can resume without opening the conversation. Mythra must match the original account, settings, checkout and successful preceding turn. This applies to eligible ChatGPT, Claude subscription and Cursor conversations. Timed prompts, attachments, delegated work and accounts that cannot be identified keep their existing delivery paths.

Queued follow-ups wait for the conversation to reconnect. If the window closed while sending a message, check the conversation before choosing **Retry**. The provider may already have received it. When the previous run cannot be identified, automatic delivery pauses.

[Checkpoint recovery](checkpoint-recovery.md) keeps a running turn’s starting snapshot open while that same turn continues. If the app cannot match the run, it keeps the starting point available for inspection.

## When output is saved

Claude and Cursor request an early save as soon as a running turn has a transcript change with a matching event position. Later changes are grouped together. During continuous output the app aims to save every five seconds, and it requests another save when the turn finishes.

Hiding the window or detaching the workspace also asks the app to save pending changes. A temporary write failure gets up to two automatic retries. A sudden crash or reload can still interrupt a write before it reaches disk.

## When a turn goes quiet

The app checks for missed events when Claude or Cursor skips a sequence number. It also checks quiet turns periodically and when you return to the app. After 45 seconds without an update, a turn with a known identity becomes eligible for a check. There is no automatic timeout. A slow turn, a pending start or stop, and an unanswered permission request can all be legitimate.

The app leaves a turn alone when the runtime is unreachable or the evidence belongs to a different turn. A newer update also cancels a pending decision. A provider-confirmed interruption is shown separately from a failure. When Claude or Cursor has definitely stopped and no final result can be recovered, you’ll see **Run ended without a confirmed result**. Review the saved work before deciding whether to retry.

## Limits

The Codex runtime keeps the latest unacknowledged outcome for up to 512 conversations. Each record contains only conversation and turn IDs and the outcome. Replacing the runtime clears those records. The desktop host separately keeps up to 512 unacknowledged interrupted turn identities across runtime replacements until you quit. A completed status alone cannot recover missing text.

The desktop process keeps at most 4,096 recent Claude or Cursor events or 8 MiB per thread, with a shared limit of 64 MiB or 256 threads. It discards old entries as it fills. The event history disappears when you quit the app. Saved conversations remain on disk.

A long interruption, a missing save, or a turn that started and ended before its first recoverable save can leave gaps. In particular, the app may have the final answer without every intermediate step. A partially streamed tool input is only complete when the provider reports the complete tool call. If you see a warning about missing output, inspect the saved conversation and current files before repeating any work.

## How the app prevents duplicate output

If an event subscription fails during startup, Mythra Code makes up to three more attempts to connect. It only retries the connection. A pending answer can be claimed by one device at a time. When you answer a nonblocking Codex question on a paired computer, the host records an acknowledgement without copying your answer into the local question form.

The app saves the current turn's event position, stream identifiers and usage counters in the same SQLite transaction as its transcript. It subscribes to live events before consulting the desktop process, holds new arrivals for each recovering thread, and replays only matching output after the saved position. A position belongs to one native event history and never applies to another. New arrivals already covered by replay are discarded. The app restores interactive requests from the provider's pending list independently of transcript text.
