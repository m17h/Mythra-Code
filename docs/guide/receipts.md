# Tasks, attempts and the Receipt

An agent saying "done" isn't proof. The Receipt shows what Mythra found out for itself.

![Three attempts at one task side by side: what passed, what failed and what looks risky](images/receipt.png)

- A **task** is what you asked for.
- An **attempt** is one agent's try at it. The first is A, the next is B.
- A **Receipt** is made each time an attempt finishes a round of work.

Receipts need a project that uses Git.

## Open a Receipt

Press **Open Receipt** in your [Inbox](inbox.md). Or press `Ctrl+K`, find the thread, and press
`Ctrl+Enter`. Opening a Receipt never accepts anything.

## What it shows

| Part | What it tells you |
| --- | --- |
| **Done when** | What you said must be true, and what has been proven. |
| **Checks** | Your project's own checks, run by Mythra. |
| **Reproduction** | Whether a problem is really fixed. |
| **Risks** | Things worth a look: tests deleted or skipped, a new dependency, a file with secrets touched. |
| **Agent says** | The agent's own words, kept apart from the facts. If it filed no report, you see its last message. |
| **Second opinion** | What another agent thought, if you asked for one. |
| **Findings** | Notes on the changes: yours, and the second opinion's. |
| **Changes** | Every changed file, line by line. |

If files change after something passed, the Receipt says so and stops counting it. **Re-run** checks it
again.

## Set up your checks once

1. Press ⋯ beside the project's name and choose **Checks & Run**.
2. Turn on **Trust this project to run its commands**.
3. Press **Add** beside the checks Mythra found, or use **Add a check** for your own, such as `npm test`.

They run each time an attempt finishes.

## Say what "done" means

Point at a message or a command in a thread and press the pin, **Add to Done when**. Then choose a kind:

- **Statement**: something that must be true, like "Totals never show more than two decimals". You sign it
  off.
- **Command**: Mythra runs it, and it passes or fails.
- **Manual check**: something you try yourself, then sign off.

**Sign off** means you've looked and it's true. If something fails and that's fine, choose **Accept…** and
say why. It stays marked as failed, with your reason beside it.

## Prove that a bug is fixed

Under **Reproduction**, press **Add a check** and give a command that fails while the bug is there. Mythra
runs it twice: on the files the task started from, and on the attempt. You want to read "It fails on the
starting files and passes here."

Mythra always runs the script as you approved it. If the agent edits that script, the pass still counts, and
the Receipt tells you about the edit. If the agent changes any other test, the Receipt says to look before you
trust the pass.

## Try another approach

Not convinced? Press **Try another approach**, choose a model, and press **Start attempt**. It begins from
the same files with the same request, and doesn't see the first attempt. The Receipt then shows them side
by side. Press a column's heading to choose that attempt.

Did one attempt get more help from you than the other? Its column says so, for example **1 extra instruction**.
Choose that attempt and press **Got 1 extra instruction from you** to read what you told it.

If it costs extra, or may use up your plan, Mythra [asks first](usage.md#before-extra-work-starts).

## Ask for changes

1. Under **Changes**, press a line number, or drag over several.
2. Write what should change, and choose **Blocker**, **Should fix** or **Note**.
3. Press **Request changes**. Mythra puts your open notes, and any **Done when** command that failed, in
   one message. Edit it, then send it.

Notes stay open until you press **Resolve**.

## Get a second opinion

Under **Second opinion**, press **Ask for one…**. An agent from another provider reads the changes and
lists what it would fix. It can't change anything. It runs only when you ask, on the plan or key shown
under **Who pays**. If it costs extra, or may use up your plan, Mythra
[asks first](usage.md#before-extra-work-starts).

## Keep it, then land it

1. **Keep A** saves the work as a commit on the attempt's own branch. Nothing is merged or sent anywhere.
2. **Land** puts it where you want it.
   - **Merge into my branch** puts it on the branch the thread started from, on this computer.
     Nothing is pushed. If the branch is on GitHub too, **Push to GitHub** appears afterwards, for when you want it there.
   - **Push and open a pull request** sends it to GitHub for review. You need to be signed in to GitHub; if you
     aren't, there's a button for it right there. When it's ready, press **Merge pull request** on the Receipt.

![The Land window, with its two ways to land](images/land.png)

**Changed the same files yourself?** Land tells you before anything runs, and you choose:

- **Set them aside, then put them back** moves your changes out of the way for a moment while your branch
  updates, and puts them back.
- **Commit my changes** saves them as a commit on your branch first. You can edit the message.

Your changes in other files stay as they are. If yours no longer fit after the merge, they aren't lost: the
Receipt says where they are and has a **Put them back** button. Where both of you changed the same lines, the
file then shows both versions, marked, so you can pick.

**Land can't start because of files in the attempt's folder?** They were there before the task, or changed after
you kept it, so they aren't in the kept commit. Land names them and the folder. Stash them there with
`git stash -u`, then press **Look again**. Mythra never moves them for you.

Your checks run first, on exactly what would land. If a check fails, or your branch changed the same lines,
nothing lands. **Hand to the agent** asks the agent to sort out a conflict.

Once the work has landed, Mythra removes the attempt's copy, unless it holds unsaved changes or something
is still working in it. For a pull request, that's after it's merged, from Mythra or on GitHub. The Receipt lists what was
removed and what was kept.

## Not using it?

- **Discard A** records that you won't keep it. Nothing is deleted.
- **Mark reviewed** only says that you've looked. The thread no longer shows as ready to review.
