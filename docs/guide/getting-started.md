# Getting started

Install Mythra Code, connect an agent, and get your first piece of work done.

## What you need

- **A Mac with Apple silicon and macOS 14.5 or later, or a PC with 64-bit Windows.** We test on Windows 11.
  To see your version of macOS, open the Apple menu and choose **About This Mac**.
- **A coding agent.** Claude Code or Codex, with a subscription or an API key.
- **[Git](https://git-scm.com/downloads).** It keeps track of changes to files. Mythra uses it to give each
  thread its own copy of your project, and to show you exactly what changed. You don't have to know Git, but it
  has to be installed. On a Mac, open Terminal and type `git --version`: if Git is missing, your Mac offers
  to install it.

## 1. Install the app

Open the [latest release](https://github.com/m17h/Mythra-Code/releases/latest) and download the file for your
computer.

**On a Mac:**

1. Download the file that ends in `.dmg`, and open it.
2. Drag **Mythra Code** into **Applications**.
3. Open it from Applications, or with Spotlight. The first time, macOS asks whether you're sure you want to
   open an app downloaded from the Internet. Choose **Open**.

**On Windows:**

1. Download the file that ends in `setup.exe`. If your browser asks whether to keep it, choose **Keep**.
2. Open it. Windows may stop you with a blue box, "Windows protected your PC", because the installer isn't
   signed with a Windows certificate. That's expected. Choose **More info**, then **Run anyway**. Only do this
   with a file from the page above.
3. Follow the steps. It installs just for you, so you don't need an administrator password.

Using 1.x already? Read [Coming from 1.x](updates.md#coming-from-1x) first.

### The first time you open it

Mythra Code 2 takes you through a short setup, whether you're new or used 1.x before. It starts on still water
that says "Click anywhere to start". Move the pointer and the water stirs. Click, or press Enter or Space, and
it lands like a drop of water, with its sound. When the ripples are gone, a short animated scene with music plays
to the end (about 25 seconds in all). Then press **Get started**. If you used Mythra before, it says "Welcome to
the new Mythra Code", and steps you've already done show a tick.

![The setup, on its Agents step: Claude Code and Codex are ready](images/setup.png)

1. **Agents**: shows which ones are ready. You need one to go on.
2. **GitHub**: only if you want it. Press **Skip for now** if you don't.
3. **Project**: your first one.
4. **Look**: light or dark, an accent color, and the model new threads start with. It also says what the
   [anonymous usage counts](privacy.md#anonymous-usage-counts) are, with **What's shared** to see exactly what.
5. **Tour**: how Mythra works, in six pictures.

Press **Finish later** to stop, and **Finish setting up** in the sidebar to go on. To see it again, open
**Settings › General** and press **Take the tour** or **Open setup**.

The rest of this page explains the same steps in more detail.

## 2. Connect an agent

Mythra uses the agents on your computer. You need at least one:

| Agent | Works with | Set it up |
| --- | --- | --- |
| Claude Code | A Claude subscription or an Anthropic API key | [Install it](https://code.claude.com/docs/en/setup), then sign in from Mythra |
| Codex | A ChatGPT plan or an OpenAI API key | [Install it](https://developers.openai.com/codex/cli), then sign in from Mythra |

Installing one may ask you to run a command. To run one on Windows, press the Windows key, type `powershell` and
press Enter. On a Mac, open **Terminal**: press ⌘Space, type `terminal` and press Return. Then type the command
and press Enter again.

Once it's installed, press **Check all again** on the setup's **Agents** step. Or press **Settings** at the bottom
of Mythra's sidebar, choose **Providers** and press **Check all**. An agent you're already signed in to says **Ready**.
If it says **Needs sign-in**, press **Sign in** beside it and finish in your browser. See
[Sign in, or sign in again](providers.md#sign-in-or-sign-in-again).

OpenRouter and Cursor work too. See [Providers, accounts and API keys](providers.md).

## 3. Add a project

A project is a folder you work in.

1. Press **Add project** in the sidebar.
2. Choose **A folder you have**, **A new folder** or **Clone a repository**. If your folder has no Git yet, Mythra
   [sets it up](#if-your-folder-has-no-git-yet). A new one has it from the start. **Make a private repository on GitHub** also puts it on your GitHub account.
   Cloning copies a repository from GitHub, picked from your list or by its address.
   If you aren't signed in, press **Sign in to GitHub** right there, or in **Settings › GitHub**.
3. Go through the other steps, or skip them:
   - **Instructions**: notes every agent reads before it starts.
   - **Agents**: how much agents may do on their own, and which model starts a thread.
   - **Checks & Run**: commands that prove the work is right, such as your tests, and the one that starts
     your app. They run only after you trust the project.
   - **Skills**: which skills agents may use here.
4. Press **Done**.

You can change all of this later, from the ⋯ button beside the project's name. **Agents** there sets what
new threads start with. Threads you already have keep their access, model and effort.

### Put a project on GitHub

Press ⋯ beside the project's name, open its settings and choose **Publish to GitHub…**. The repository is private
unless you turn that off. Once it's there, the same place shows whether GitHub has everything, with **Push to GitHub**
when it doesn't. Mythra pushes only when you press a button for it.

### If your folder has no Git yet

Mythra makes the folder a Git repository and saves your files as its first commit. Nothing is sent anywhere,
and none of your files are changed or moved. It leaves out:

- files that look like passwords or keys, such as `.env`
- files over 50 MB
- folders that are Git repositories of their own
- if the folder has no `.gitignore`, what a program can make again, such as `node_modules`

Mythra names the files it left out for one of the first three reasons. They stay in your folder, but a
thread's own copy doesn't have them.

If you choose a folder inside a Git repository, the project is the whole repository.

A project you added before Mythra did this isn't changed until you say so. Press **Set up Git** on the New
thread screen, or in the project's settings. Until then agents work straight on your files, one thread at a time.

## 4. Start a thread

1. Press **New thread** and choose the project.
2. Say what you want, the way you'd explain it to a colleague.
3. Below the box, choose the model and what the agent may do. **Ask first** is a good start: the agent
   asks before each edit, and before each command that could change something.
4. Press Enter.

The agent works in its own copy of your project, so your files stay as they are until you decide to land
the work. You can start another thread right away. [Where a thread starts](threads.md#where-a-thread-starts)
explains which version of your code it gets.

## 5. Look at the result

Finished work shows up in your [Inbox](inbox.md). Press **Open Receipt** to see what was checked, what
changed and what looks risky. Happy with it? Press **Keep A**, then **Land**, and the work goes into your
project. [Tasks, attempts and the Receipt](receipts.md) explains each step.

## Just want to talk?

For a question that isn't about a project, press **New thread** and choose **Chat**. A chat gets a
private folder of its own.

## Make it look your way

**Settings › Appearance** sets light or dark, the accent color, the fonts, the size of conversation text and how
tall rows are. They stay as you set them, whatever your computer's own settings say.

**Motion** is **Full** or **Reduced**. With **Reduced**, nothing slides or scales: changes fade quickly instead,
and the welcome's water stays still.

## Words you'll see

| Word | What it means |
| --- | --- |
| Thread | One conversation with an agent, about one piece of work. |
| Turn | One message from you, and everything the agent did with it. |
| Attempt | One try at a task. The first is A. If you ask for another try, it's B. |
| Worktree | The separate copy of your project that a thread works in. |
| Receipt | Mythra's own record of what an attempt changed, and whether it works. |
| Check | A command that proves something works, such as your tests. |
| Commit | A saved set of changes in Git. |
| Branch | A line of work in Git. Most projects have a main one, called `main`. |
| Land | Put finished work into your project. |
| Provider | What runs the model: Claude Code, Codex, OpenRouter or Cursor. |

## Handy keys

| Keys | What they do |
| --- | --- |
| `Ctrl+K` | Search threads, what was said in them, projects and commands |
| `Ctrl+N` | New thread |
| `Ctrl+1` | Inbox |
| `Enter` | Send |
| `Shift+Enter` | New line |
| `Ctrl+.` | Stop the agent |

On a Mac, press ⌘ where this guide says Ctrl, and ⌥ (Option) where it says Alt. The rest are in
**Settings › Keyboard**. This guide opens from the app: press `Ctrl+K` and type `help`.
