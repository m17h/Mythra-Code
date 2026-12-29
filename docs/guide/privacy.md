# Privacy and your data

Mythra keeps your work on your own computer. There's no Mythra account. The only thing Mythra tells us is
[anonymous usage counts](#anonymous-usage-counts), once a day.

## What leaves your computer

| What | Where it goes | When |
| --- | --- | --- |
| Your messages, and what the agent reads in your files | The provider you chose | While an agent works |
| Your first message in a thread | The provider that writes the thread's title: Codex when it's ready, otherwise Claude Code, unless you choose another | Once per thread. To turn it off, use **Name new threads for me** in **Settings › General** |
| Your voice | OpenAI or OpenRouter, whichever key you saved | Only when you dictate |
| Your API key | The provider it belongs to | When you save it, and when it's used |
| Anonymous usage counts | Mythra's own server | Once a day |
| Your changes | GitHub | Only when you choose **Push and open a pull request** or **Push to GitHub** |
| A project with its history | GitHub | Only when you choose **Publish to GitHub** |
| A new project's name and its empty first commit, with your name and email | GitHub | Only when you turn on **Make a private repository on GitHub** |

Sharing a thread as a web page uploads nothing: Mythra saves a file, and you decide who gets it.

Mythra also asks GitHub whether there's a new version, and your providers which models they have and how much
is left on your plan or key. When you open
**Settings › Updates**, it asks where Claude Code and Codex are published for their newest versions. Nothing of
your work goes along with those questions.

Good to know:

- Claude Code, Codex and Cursor are programs of the providers themselves. Their own privacy rules apply, and
  they keep their own records on your computer.
- To show how much of your Cursor plan is used, Mythra opens Cursor's command-line tool out of sight, at most
  every five minutes, reads its usage screen and closes it. Cursor's tool asks Cursor for the numbers. No message
  goes to a model.
- Agents can use the internet, for example to look something up or install a package.
- With OpenRouter, a few technical details go along, such as the path of your project folder.
- If you sign in to GitHub, Mythra asks GitHub for your account's name and number, and now and then whether the
  sign-in still works. You sign in on GitHub's own page, so Mythra never sees your password.
- With that sign-in Mythra also fetches from your projects' repositories, lists your repositories when you
  clone one, and opens and merges pull requests when you ask.

## Anonymous usage counts

It tells us how many people use Mythra Code, how often, and with which models. **Settings › Privacy** lists
exactly what we receive and what we never receive, and the setup says it once too.

**What we receive, once a day**, for each day you used Mythra:

- a random ID, made on this computer. It isn't based on you, your accounts or your computer
- the date
- the app version, and whether it's the beta
- Windows or macOS, and its version, such as Windows 11
- the type of processor
- how many turns ran on each provider and model, for example "Opus 5.6: 14". A model that isn't a well-known
  public one only counts as "other"

**What we never receive:** your chats, prompts or replies, your code or files, project or file names, account
names or e-mail addresses, or keys. We never store your IP address.

It goes to Mythra's own server. If a day's counts can't be sent, Mythra tries again the next day, for up to a
week, and never shows you an error about it.

**The counts are always on.** There's no switch for them, and the environment variable `DO_NOT_TRACK` doesn't stop
them. If you turned them off in 2.0.0, you're counted from the update to 2.0.1 on. Nothing from before it is sent.

## Where your data is

Most of it is in the `.mythra` folder in your home folder: `C:\Users\<you>\.mythra` on Windows,
`/Users/<you>/.mythra` on a Mac.

| What | Where |
| --- | --- |
| Threads, settings and logs | `.mythra/code` |
| The copies of your projects that threads work in | `.mythra/code-worktrees` |
| Snapshots of your files, for Undo and the Receipt | In each project's own Git data, its `.git` folder |
| Files from chats | `.mythra/code-chats` |
| Accounts you added | `.mythra/code-accounts` |
| The window's own files, such as your theme | `.mythra/code-window` on Windows. On a Mac, macOS keeps them in your Library folder. |

Before an update changes how Mythra stores your threads, it saves a copy of them in `.mythra/code/backups`.
Copies older than 30 days are deleted, but the newest one always stays.

Settings you share with everyone on a project are in the project itself, in `.mythra\project.json`.
That file can't give agents **Edit files** or **Full access** by itself: you choose that in Mythra, and your
choice stays on this computer.

## API keys

Your keys are in your computer's own safe place for passwords: Windows Credential Manager, or the Keychain on a
Mac. They're not in Mythra's files, and Mythra never shows a saved key again. To take one out, open its provider in
**Settings › Providers** and press **Remove**.

If you sign in to GitHub, that sign-in is kept there too. To take it out, press **Sign out** in
**Settings › GitHub**. On Windows, uninstalling with your keys deletes it as well. To see or end what you allowed on GitHub's
side, look for **Mythra Code** under **Applications** in your GitHub settings.

An agent with **Full access** can do anything your own account can, on your whole computer. Give it only to
work you trust.

## Delete your data

Removing a thread takes it out of Mythra and deletes its copy of your project. The text of the conversation
stays in Mythra's own files until you delete those.

To delete everything on Windows, [uninstall Mythra](updates.md#uninstall) and tick **Also delete my Mythra
Code 2 threads, settings and keys (1.x data is kept)**. That deletes:

- your threads, settings and logs, and the files from chats;
- Mythra's copies of your projects, with any changes in them that nobody kept;
- the accounts you added;
- the API keys you saved in Mythra, and your GitHub sign-in;
- the window's own files, which hold how Mythra looks, what you had open last, and what was in your Inbox then;
- the random ID for usage counts. A new install makes a new one.

You can't undo it. If you want to go on with an empty Mythra, install it again.

On a Mac, you delete it yourself:

1. In Mythra, remove your keys in **Settings › Providers** (the dictation key too), and press **Sign out** in
   **Settings › GitHub**.
2. Quit Mythra, and drag it from Applications to the Trash.
3. In Finder, open your home folder and press ⇧⌘. (Shift, Command and period) to see hidden folders.
   Open `.mythra` and delete `code` and every folder whose name starts with `code-`. Leave `library` alone:
   it belongs to Agent Relay.

This stays:

- **Your own project folders**, and what Mythra added to their Git data: the branches whose names start with
  `mythra/`, and the snapshots, which Git doesn't list among your branches.
- **Everything from 1.x**, its keys included.
