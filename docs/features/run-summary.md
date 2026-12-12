# Review a run

Open the status line above an agent’s reply to inspect the work behind it. The line shows the duration when the provider recorded one. Runs with tool activity open a summary. **Full activity** opens the searchable record with the individual steps, including earlier attempts. Live runs and search matches open the activity record directly.

## Review saved work

- **Review saved diff** opens the before-and-after snapshots for that run in **Changes → Checkpoints**. The counts cover the working folder during that interval. Concurrent edits from people or other threads can be included. The checkpoint card offers restore options with a separate confirmation.
- **Files reported** lists paths from the agent’s file operations. A file link opens the **current diff**. A later edit or commit can change what you see there.
- **Commit current changes…** opens the commit form for the current checkout. **Pull requests** opens the thread’s Git panel. Neither action writes files or publishes anything.

The saved diff needs a single completed checkpoint with the same thread and turn IDs. Older records, missing snapshots, ambiguous turns and removed worktrees can leave it unavailable. On a connected computer, **Find saved diff** requests the matching snapshot from the host when you click. The host can return a partial diff or a limited list of recent checkpoints. Older hosts may lack the turn link.

## Read the evidence

**Project checks** shows results for the project’s saved Checks command when the agent ran it through Mythra and the run retained its receipt. The result includes the exit code when available. A command run separately in a terminal or a claim in the final response cannot mark these checks as passed. The result describes that execution, even if files changed later.

The summary also shows the latest command with a short output excerpt and highlights earlier unsuccessful steps. An unsuccessful attempt can be followed by a successful retry. The local summary counts distinct sub-agent threads with recorded spawn identities and shows their execution models when reported.

**Main turn** shows a USD estimate for usage attributed to that turn at the API rates available when it ran. A subscription bill may differ. Separately metered children are excluded. The local ledger keeps up to 100 recent turn estimates per retained thread. Older history, incomplete pricing and mixed turn IDs can leave an estimate unavailable. **Thread usage** opens the broader usage view for a project conversation.
