# Checkpoint recovery

Open **Changes → Checkpoints** to inspect a run’s saved file states. Automatic checkpoints capture the working folder before a run and again when it ends. Git snapshots can include edits made by other people, tools or conversations in the same folder. Ignored files stay outside the snapshot.

## After a restart

Mythra Code waits for provider recovery before taking a new snapshot for an unfinished local run.

- If the same turn is still working, its checkpoint stays open until the turn ends.
- **Recovered after restart** means the app captured the folder as it existed during recovery. This can include edits made while the app was closed.
- If turn identities conflict or several unfinished runs claim the same conversation, the app keeps the starting snapshots and marks those runs interrupted. A before-only checkpoint can restore its starting state.
- If the starting snapshot was never confirmed, the app marks the checkpoint failed and requests cleanup of any unfinished private Git reference.
- Runs started from another device use that device’s original authorization. After a restart the host keeps the starting point for an unfinished remote checkpoint.

Recovery does not resend a prompt, repeat a workflow command or restore files automatically. A restore requires confirmation and creates a safety copy first.

## Ownership and storage

The workspace session owns the checkpoint service and serializes Git operations by normalized folder path. The React hook publishes the current workspace context and subscribes to service state. Reattaching the view leaves captures and queued operations with their original owner.

The service saves the turn ID as soon as it observes the provider start. It rejects a predecessor’s completion and any completion that conflicts with the saved ID. A caller waiting for the same pending completion shares the Git operation. Older checkpoints without a turn ID can still be recovered as folder snapshots. Recovery never assigns them a turn from replay.

The service uses the existing `kiwi.checkpoints` and `kiwi.checkpointHeads` records. While a remote update owns these records, local edits wait and then apply to the adopted state. Initial and final snapshots are separate writes. A crash before persistence finishes can leave a checkpoint without its turn link or last snapshot.
