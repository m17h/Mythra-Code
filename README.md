<img src="legacy/brand/mythra-code-logo.svg" width="72" height="72" alt="">

# Mythra Code

A desktop app for macOS and Windows for getting work done with AI coding agents. You say what you want, and
agents such as Claude Code and Codex do it, several at once if you like. Mythra checks the results itself and
shows you which work is really finished.

It's for anyone who hands work to coding agents and keeps asking: which one needs me, is it really done, and
can I trust it?

**[Download for macOS or Windows](https://github.com/m17h/Mythra-Code/releases/latest)** ·
[User guide](docs/guide/README.md) · [What's new in 2.0](docs/releases/2.0.0.md) ·
[Report a problem](https://github.com/m17h/Mythra-Code/issues)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/guide/images/receipt-dark.png">
  <img src="docs/guide/images/receipt.png" alt="Three attempts at one task side by side: what passed, what failed and what looks risky">
</picture>

## What it does for you

- **Shows proof, not promises.** When an agent finishes, Mythra runs your project's checks and gives you a
  [Receipt](docs/guide/receipts.md): what passed, what changed, and what looks risky.
- **Leaves your files alone until you're ready.** Each thread works in its own copy of your project. Press
  **Land** when you're happy with the work, and **Undo this turn** when you're not.
- **Tells you who needs you.** The [Inbox](docs/guide/inbox.md) lists every thread that has a question, needs
  your approval or finished while you weren't looking, from all your projects. It leaves once you've dealt with
  it. A notification tells you too, on Windows and on a Mac.
- **Compares.** Let two models try the same task and see the results side by side, or ask another provider for
  a second opinion.
- **Works with GitHub.** Sign in once in Mythra to clone, publish, push, and open and merge pull requests.
  Nothing is pushed unless you press the button.
- **Works through your plan.** Send items from a [checklist](docs/guide/plans.md) to agents, and tick them
  when the work has landed.
- **Lets agents help each other.** Say "have Codex review this when you're done" and Claude arranges it. Agents
  can start helpers, start agents in other threads, and read your other threads when you ask. One line in the
  chat, such as "3 agents working · 1 waiting", shows who's at work.
- **Keeps an eye on cost.** See [what's left on your plans](docs/guide/usage.md) and what your AI tools used,
  and set a spending limit for API keys.
- **Runs your app** with [one button](docs/guide/run.md), and [listens](docs/guide/voice.md) when you'd rather
  talk than type.

## What you need

- **A Mac with Apple silicon and macOS 14.5 or later, or a PC with 64-bit Windows.** We test on Windows 11.
- **At least one of these**, with your own account:

  | | Works with |
  | --- | --- |
  | Claude Code | A Claude subscription or an Anthropic API key |
  | Codex | A ChatGPT plan or an OpenAI API key |
  | OpenRouter | An OpenRouter API key, with Codex installed |
  | Cursor | Your Cursor account |

- **[Git](https://git-scm.com/downloads)**, so each thread can have its own copy of your project.

## Install

Open the [latest release](https://github.com/m17h/Mythra-Code/releases/latest) and download the file for your
computer.

- **Mac:** the file that ends in `.dmg`. Open it and drag Mythra Code into Applications. The first time you
  open it, macOS asks whether you're sure you want to open an app downloaded from the Internet. Choose **Open**.
- **Windows:** the file that ends in `setup.exe`. Open it. Windows may show a blue box that says "Windows
  protected your PC", because the installer isn't signed with a Windows certificate. That's expected: choose
  **More info**, then **Run anyway**. Only do this with a file from that page.

Then follow [Getting started](docs/guide/getting-started.md). The first time Mythra opens, a short setup
takes you through the rest.

**Coming from 1.x?** 2.0 installs itself like any other update, and welcomes you with the same setup. You start
fresh: your old threads, settings and keys don't come along. On a Mac, update macOS to 14.5 or later first: 1.x
installs 2.0 on an older macOS too, but 2.0 won't open there until you do. Read
[Coming from 1.x](docs/guide/updates.md#coming-from-1x) first.

## Your data

Your threads and settings stay on your computer, in the `.mythra` folder in your home folder. API keys are kept
in Windows Credential Manager or the macOS Keychain. There's no Mythra account. What you give an agent goes to
the provider you chose.

Once a day, Mythra sends us anonymous usage counts: a random ID made on your computer, the date, the app
version and whether it's the beta, Windows or macOS and its version, the type of processor, and how many turns
ran on each provider and model. Never your chats, prompts or replies, your code or files, project or file names,
account names or e-mail addresses, or keys, and we never store your IP address. To turn it off, use **Share
anonymous usage counts** in **Settings › Privacy**, or set `DO_NOT_TRACK=1`.
[Privacy and your data](docs/guide/privacy.md) has the details.

## For developers

- [docs/development.md](docs/development.md): setup, commands and layout.
- [AGENTS.md](AGENTS.md): the rules for every agent that works on this repo. Agents, read it first.
- [docs/README.md](docs/README.md): the [plan](docs/rebuild/PLAN.md), specs and decisions.
