# Working in a thread

A thread is one conversation with an agent, about one piece of work.

![A thread: your request with its Done when list, the agent's reply, and the message box below](images/thread.png)

## Where a thread starts

A new thread gets its own copy of your project, from one of your Git branches. The New thread screen shows
which one, next to the project's name. Press it to pick another. The work also lands on that branch, even if
you switch branches in the meantime.

- **The newest version.** If the branch is also on GitHub and has newer commits there, the thread starts from
  those. Your own folder isn't changed. If Mythra can't reach GitHub within a few seconds, or both sides have
  commits the other doesn't, the thread starts from the version on your computer and says so.
- **Changes you haven't committed** aren't in the copy. Mythra tells you before you send. **Commit them first**
  saves them as a commit, so the agent has them. **Start anyway** goes on without them.

## Choose the model and what the agent may do

The buttons under the message box set the model, how hard it thinks (**Effort**), and what the agent may
do. You can change them at any time. Changes count from your next message.

Star the models you use most, and they show under **Favorites**. Drag them into the order you like: new
threads start with the one at the top, unless the project has its own default. The list shows only providers that
are [set up](providers.md). New threads start on
**Medium** effort. To change that, right-click another level.

| Access | What the agent may do |
| --- | --- |
| **Read only** | Read and answer. It doesn't change your files. |
| **Ask first** | It asks you before each edit, before each command that could change something, and before it uses a tool of your own. |
| **Edit files** | It edits without asking. Commands ask first, or run in a sandbox (fenced in) if the agent has one. |
| **Full access** | Anything your own account can do on this computer, without asking. |

New threads start on **Ask first**, unless your project says otherwise. Cursor doesn't offer it: it can't
ask before an edit, so it starts on **Read only**.

To give a project its own default, open its settings, then **Agents**, and choose a level under
**Permissions**. The New thread screen shows the level that counts, and you can still pick another there.

A project's settings can come with its code. So if a repository's own settings ask for **Edit files** or
**Full access**, Mythra leaves new threads on **Ask first** and tells you under **Permissions**. Press
**Allow** there if you want it. A repository can always ask for less, such as **Read only**.

**Tools of your own** are the ones you connected to Claude Code or Codex yourself: MCP servers, plugins and,
for Codex, the apps in your ChatGPT account. The agent can use them in Mythra too. On **Ask first** it asks
about every one, unless you told Claude Code or Codex to always allow it. On **Read only** and **Edit files**,
Codex uses a tool without asking if the tool calls itself harmless.

## Answer the agent

When an agent needs permission, choose:

- **Allow once**: just this time.
- **Allow for this thread**: don't ask again for the same kind of thing in this thread. After you
  restart Mythra, or change the model or the account, the agent may ask again.
- **Deny**: the agent is told no, and works on without it.
- **Deny and stop** (Codex): the agent is told no, and stops.

The same buttons wait in your [Inbox](inbox.md) too.

What you allow runs with your own account's rights, so read a command before you allow it.

### When it has a question

An agent can stop to ask you something, whatever it's allowed to do.

![An agent's question, with three answers to pick from and a box for your own](images/question.png)

- Pick an answer, or press its number. You can also type your own under **Something else…**.
- With several questions, you see one at a time. **Next** and **Back** move between them. Nothing is sent until you
  press **Send answers**.
- **Skip** lets the agent go on with its best guess.

## Send a message while it works

- **Enter** puts your message in line. The agent gets it when it's done with the last one.
- **Ctrl+Enter** sends it right away, into the work that's going on.
- **Stop** (`Ctrl+.`) stops the agent.

A message marked **Held** wasn't sent, because something changed after you wrote it. You picked another model,
say, or the work before it was stopped. Point at it to see why. Press **Send now** if you still want it sent.

Type `@` to point the agent at a file. Press + to attach images.

## Point at part of an answer

Select any text in an agent's answer and press **Feedback**, or `Ctrl+Shift+F`. It goes along with your next
message, so the agent knows exactly what you mean.

![Text selected in an agent's answer, with the Feedback button under it](images/feedback.png)

You can add several before you send. Each one sits above the message box: press it to see where it came from, or ×
to take it off.

## Open files and links

- **Files**: when an agent names a file from the thread's folder, the name is a link. Press it to see the file in
  File Explorer, or in Finder on a Mac. The file itself doesn't open or run.
- **Web links**, and addresses like `localhost:3000`, open in your browser. If a link's text names another site than
  the one it opens, Mythra asks first.

## Ask for a picture or a page

Say "show me how sign-in works as a diagram", "chart these numbers" or "make a page I can try this on", and the
agent can draw it right in the thread. Buttons, sliders and charts on a page work where it stands.

![A page an agent made: three figures and a table, as part of its answer](images/page.png)

- Point at it for **View source** and **Full size**.
- Ask for a change, and the agent can update the same page. The arrows go back to earlier versions.
- A page can't use the internet, and a link on it always asks before it opens.
- A page is the agent's work, not Mythra's. Never type a password into one.

## Undo a turn

A turn is one message from you, and everything the agent did with it. Point at your message and press
**Undo this turn**. Mythra lists the files that go back to how they were before that message. Later turns are
undone too. Changed your mind? Press **Redo**.

What's left can be kept and landed as usual. If the agent started a Git merge or rebase in those turns and
didn't finish it, Undo cancels that too, and Redo brings it back. Commits it made stay.

Only files go back. The conversation stays, and the agent isn't told, so mention it in your next message.

## Continue with another provider

Open the thread's title and choose **Hand off…**. Mythra writes a briefing from what it knows: your
request, what changed, and how the checks went. Edit it if you like, then continue with any model, in the
same files or in a new copy.

You can also pick another provider's model under the message box. An agent can't read what you said to
another provider's, so Mythra asks first:

- **Hand off…** opens the same briefing, for the model you picked.
- **Start fresh on …** stays in this thread, but the new agent sees only your files, nothing you said before.
  The thread shows where it started.

Another model or account of the same provider just goes on with the conversation.

## Let agents work together

Just ask, in your own words:

- "Have Codex review this when you're done."
- "Start three threads, one for each of these bugs."
- "Open a chat that looks into venues for the offsite."
- "What did we decide in the thread about the login page?"

Where an agent starts helpers, the conversation shows one line, such as "3 agents working · 1 waiting", and later
"4 agents finished". Press it to see what each is doing. The list opens on the right, and **Agents** at the top
right opens it too. You see the ones of the thread you're in. Press one to follow its work. They ask the agent
that started them for permission, never you, and never get more access than it has.

When Mythra passes the helpers' results back to the agent, that's one quiet line too, such as "Agent updates went
to Opus 5.6 · 3 times". The number counts the times, not the agents.

In **Settings › Sub-agents** you can say how and when to use other models, and how many helpers may work at once:
in one thread, and on your whole computer. Each can be any number, or **No limit**. Helpers over the limit wait,
say which limit holds them, and start by themselves when another finishes.

When you ask, an agent can also start agents in other threads and chats. Those are in the sidebar like your own.
They ask you, not the agent that started them, and their agents can have helpers too. And when you ask about
another thread, the agent can find it and read it.

## See what the agent knows

Press the eye button, **What this agent sees**, for the instructions, skills and tools this thread's agent
gets. More in [Skills and Agent Relay](skills.md).

## Close the window while agents work

Mythra asks what you want:

- **Leave them running**: only the window closes. You still
  [get told](inbox.md#get-told-when-something-needs-you) when one needs you or is done. To open the window again,
  press Mythra's icon beside the clock on Windows, or in the menu bar on a Mac.
- **Stop them and quit**: next time, their threads say **Interrupted**.
- **Cancel**: nothing changes.

If something finished, failed or needs you when you open Mythra again, you start in your
[Inbox](inbox.md).

With **Keep running in the tray** in **Settings › General**, closing the window always leaves them running,
without asking.

### Quit while agents work

**Quit** in the menu of Mythra's icon (beside the clock on Windows, in the menu bar on a Mac) asks too:

- **Wait for running work**: no new work starts. The agents finish what they're doing, and then everything exits.
- **Stop it**: running work stops now.
- **Leave it running**: only the window closes.

If you open Mythra again before that work is done, a bar at the top says "Finishing the last session's work…",
with how much is still going. Mythra carries on by itself as soon as it's done. If an agent asked a question in
the meantime, the bar says so: it can't be answered from there. **Stop them** ends that work: Mythra asks once,
then the agents stop and keep what they did so far. If the bar says the engine doesn't answer, press
**Retry now**, or restart your computer. Mythra never ends a program it didn't start.

## If Mythra or your computer stopped

Open the thread again. Mythra never sends a message twice by itself, so look at what it says:

- **Interrupted**: the agent was working. Send a message to go on.
- **Held**, on a message: it was still in line. Press **Send now** if you still want it sent.
- **Mythra restarted before the agent got this message**: it never went out. Press **Send it now**, or **Don't
  send** to drop it.
- **Mythra can't tell whether the agent got this message**: look at your files first. Then choose **Send it
  again**, **It arrived, carry on**, or **Don't send**. If it did arrive, sending it again repeats the work.

The last two also wait in your [Inbox](inbox.md). Once you've chosen, the thread works as before.

## Share a thread

Press **Share** at the top of a thread to save it as a web page. It looks like the thread does in Mythra, and
anyone can open it in a browser, without Mythra and without the internet.

- Turn off **Include work details** to leave out the commands, tool calls and file changes.
- **Hide your home folder** writes `~` in paths instead of your user name.
- **Look** makes the page light or dark.

The file holds the whole conversation. Mythra takes out what looks like a key or a password and tells you when it
did, but it can miss one, and it doesn't check pictures. Read the page over before you send it.

## Tidy up

- **Free up disk space** at the bottom of your [Inbox](inbox.md#free-up-disk-space).
- **Archive** a finished thread from its ⋯ button in the sidebar. **Undo** shows for a moment. After that,
  2.0 has no list of archived threads yet. Mythra won't archive a thread while its agent works, its terminal is
  open or its Run is going, and says which: close or stop that first.
- **Remove many at once** with **Edit**, beside **Projects** in the sidebar. Your project folders stay
  where they are. Mythra deletes only the copies and chat folders it made, and warns you first about
  changes nobody kept.
- **Remove one project** from its ⋯ button, with **Remove from Mythra…**. Its threads go with it; your
  folder and its files stay on your computer. Stop anything still running in it first. You can add the
  folder again at any time and start fresh. **Show in File Explorer** (**Show in Finder** on a Mac), in the
  same menu, opens the folder.
