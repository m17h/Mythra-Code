# Continue a thread with another provider

Open the provider menu below the composer after a turn finishes. Choose a different provider and confirm. Mythra Code opens a separate draft so you can review the briefing, pick a model, check the permission level and decide what to send. The source conversation stays available through a link in the new thread.

The briefing quotes the initial request and recent conversation from the loaded history. It also calls out the latest request, recent file and command activity, and previous image names when available. An activity status describes what the runtime recorded. Check the actual files and results before relying on earlier claims. If a decision was made in the middle of a long conversation, add it to the draft explicitly.

Review the excerpt for private information before sending it to a different account. On this computer, **Choose previous images** lets you select up to eight recent images from the loaded conversation. Images start unchecked. The composer shows your selections and lets you remove them. Reattach missing files manually. Quoted skill mentions do not run as shortcuts in the handoff prompt. Send the handoff before scheduling follow-ups.

## Isolated work

Sending from a managed worktree creates a **new branch and folder** based on the original branch's current commit. Mythra Code copies the staged state separately from the working files, including untracked files Git would normally add. Ignored files such as local dependencies, ignored configuration, and build outputs stay behind. You may need to set up dependencies in the new checkout. Files inside nested repositories and submodule working directories have their own Git state and do not transfer as ordinary files.

The copy happens when you send. If the source has changed since you prepared the draft, revise the briefing first. Later changes in either branch stay on that branch. Queued work, scheduled prompts, pull requests and previous checkpoints stay with their original owners. Review and merge the continuation branch when ready.

If the original checkout is busy, missing, on a different branch or has unresolved index conflicts, resolve that issue before trying again. If the copy cannot be confirmed, the handoff stops. A partially prepared branch may remain for inspection. The app does not switch the handoff to the shared folder.

## On another computer

Select the paired computer and open the source thread there. Both computers need support for isolated handoffs. The host creates the copy, runs the model and keeps the files. An isolated copy needs Work and Terminal access on the host. Reattach images you want the other provider to see. A remote handoff uses a temporary host authorization. Prepare a new handoff from the source if the host restarts, authorization expires, or the source checkout changes.
