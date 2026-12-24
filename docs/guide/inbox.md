# Inbox

Every task from every project in one list, with what's waiting for you on top. The number beside **Inbox** in
the sidebar is how many things need you.

![The Inbox: a pinned task, then what needs you, with a task's two attempts and a command to allow](images/inbox.png)

## What's in it

| Section | What's there | What to do |
| --- | --- | --- |
| **Needs you** | An agent asks permission or has a question, or a message is on hold. | Answer right there, or open the thread to see more first. |
| **Failed checks** | Work that finished, but a check failed. | Press **Open Receipt** to see what failed. |
| **Ready to review** | Work that finished and is ready for you to look at. | Press **Open Receipt**. |
| **Ready to land** | Work you kept that isn't in your project yet. | Press **Land…** and choose how. |
| **Running** | Agents at work right now. | Nothing. Open it if you're curious. |
| **Follow-ups waiting** | Threads where an agent is waiting to look at something again later. | Nothing. |
| **Idle** | The rest of your projects' threads, the latest first. | Nothing. |

The last three are folded, because nothing in them waits for you. Press one to open it.

If you tried more than one approach, the attempts (A, B and so on) stand together under their task. Press
**Open Receipt** on the task to see them side by side.

Did something finish, fail or stop to ask you while Mythra was closed? Then it opens on the Inbox, and not where
you left off.

After a restart or a crash, two things can be held for you:

- **A message** the agent didn't get, or may not have got. Choose there whether it goes out.
  [What the choices mean](threads.md#if-mythra-or-your-computer-stopped).
- **Results** from helper agents. **Deliver** passes them to the agent. **Dismiss** lets them go.

## Change the order

In the sections that wait for you, what has waited longest comes first. To change that, point at a task and
press ⋯:

- **Pin on top** keeps it above everything else until you **Unpin** it.
- **Move up** and **Move down** change its place in its section. **Back to the default order**, at the top of the
  page, takes your moves back.

## Use it without the mouse

| Keys | What they do |
| --- | --- |
| `Ctrl+1` | Open the Inbox |
| `J` and `K`, or the arrow keys | Move down and up |
| `Enter` | Open its Receipt, or else its thread |
| `Ctrl+Enter` | Allow once, or send what's held |
| `Ctrl+Backspace` | Deny, or drop what's held |
| `L` | Land work you kept. It asks how first |
| `E` | Archive the thread |
| `P` | Pin on top, or unpin |
| `?` | Show all the keys, like the **Shortcuts** button |

After you answer, the next one is selected. A second quick press does nothing, so you don't allow that one by
accident.

## When you've dealt with something

It moves down the list by itself. Work you **Keep** goes to **Ready to land**. Work you land, **Discard** or
**Mark reviewed** goes to **Idle**. To take a thread off the list, archive it.

Opening something never accepts it.

## Free up disk space

Each thread works in its own copy of your project, a worktree, and those take space. A line at the bottom of
the Inbox says how much. Press **Disk space…** beside it to see which ones can go:

- **Done with**: the work landed, or you handed it off or archived it. These are ticked for you.
- **Not finished**: you can tick these too. The thread can still be read then, but not continued or landed.
- **These stay**: Mythra won't delete them, and says why. Often there are changes in them that nobody kept, for
  example after **Discard**. To let those go, remove the thread, with **Edit** in the sidebar.

Then press **Remove**. Your own project folders aren't touched.

Want to keep them under a certain size? Press **Set budget**. Mythra then asks before it starts extra work that
would go over it, and agents can't start helpers that need a new copy. It never deletes anything because of it.

## Get told when something needs you

On Windows, Mythra shows a notification for questions, approvals, failed checks and finished work, not for every
message. They come while Mythra's window is closed too, as long as you left your agents running. The thread
you're looking at doesn't send any. On a Mac, Mythra doesn't show notifications yet: the number beside **Inbox**
tells you when something waits.

Click one to go straight to the question or the result. That works while it's on your screen. Later, open your
Inbox: what needs you is there.

Don't want them? Turn off **Notify me when something is waiting on me** in **Settings › General**.
