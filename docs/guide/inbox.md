# Inbox

The threads that want something from you, from all your projects. A thread shows up when it has a question, needs
your approval, or has finished and you haven't looked yet. It goes away once you've answered or looked at it
anywhere, and while it's working again. The number beside **Inbox** in the sidebar is how many are waiting that
you haven't seen yet.

![The Inbox: a question, more threads with a question or an approval, then finished work](images/inbox.png)

## What's in it

| Section | What's there | When it leaves |
| --- | --- | --- |
| **Needs you** | An agent asks permission or has a question, or a message is on hold. Answer right there, or open the thread to see more first. | When you've answered. |
| **Finished** | Work that's done, or that failed. | When you've seen the thread. |
| **Working** | Every thread that's working now, also one that waits for its helper agents. | When it stops working. |

**Working** is folded, because nothing in it waits for you. Press it to open it. Mythra remembers whether you left it
open.

You don't have to open finished work from here. Look at the thread in the sidebar, or open its Receipt, and it leaves
the Inbox too. If you don't need to look, point at it and press ✓ (**Mark as seen**).

Did something finish, fail or stop to ask you while Mythra was closed? Then it opens on the Inbox, and not where
you left off.

After a restart or a crash, two things can be held for you:

- **A message** the agent didn't get, or may not have got. Choose there whether it goes out.
  [What the choices mean](threads.md#if-mythra-or-your-computer-stopped).
- **Results** from helper agents. **Deliver** passes them to the agent. **Dismiss** lets them go.

## Use the sidebar as your inbox

Want to see what waits for you without opening the Inbox? Turn on **Use the sidebar as your inbox** in
**Settings › General**, under **Sidebar**. It's off until you do.

- **Waiting for you** is then at the top of the sidebar: threads that need you, and finished ones you haven't seen.
- **Working** is under it, folded. Press it to see the threads that work.
- Every other thread stays under its project, or under **Chats**. A thread goes back there once you've dealt with it.

The Inbox works the same either way.

## Use it without the mouse

| Keys | What they do |
| --- | --- |
| `Ctrl+1` | Open the Inbox |
| `J` and `K`, or the arrow keys | Move down and up |
| `Enter` | Open its thread |
| `R` | Open its Receipt |
| `Ctrl+Enter` | Allow once, or send what's held |
| `Ctrl+Backspace` | Deny, or drop what's held |
| `S` | Mark finished work as seen |
| `E` | Archive the thread |
| `?` | Show all the keys, like the **Shortcuts** button |

After you answer, the next one is selected. A second quick press does nothing, so you don't allow that one by
accident.

Seeing finished work never accepts it. It stays ready to review in the sidebar until you **Keep** or **Discard**
it on its [Receipt](receipts.md).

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

Mythra shows a notification for questions, approvals, failed checks and finished work, not for every message.
They come while Mythra's window is closed too, as long as you left your agents running. The thread you're looking
at doesn't send any.

On a Mac, macOS asks the first time whether Mythra may show notifications. Choose **Allow**. If you said no, turn
them on in **System Settings › Notifications › Mythra Code**.

Click one to go straight to the question or the result. On a Mac that works from Notification Center too. On
Windows it works while the notification is on your screen; later, open your Inbox: what needs you is there.

Don't want them? Turn off **Notify me when something is waiting on me** in **Settings › General**.
