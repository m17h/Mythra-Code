<img src="legacy/brand/mythra-code-logo.svg" width="72" height="72" alt="">

# Mythra Code

A desktop app for getting work done with AI coding agents. You say what you want, and agents such as Claude
Code and Codex do it, several at once if you like. Mythra checks the results itself and shows you which work
is really finished.

It's for anyone who hands work to coding agents and keeps asking: which one needs me, is it really done, and
can I trust it?

**[Download for Windows](https://github.com/m17h/Mythra-Code/releases/latest)** ·
[User guide](docs/guide/README.md) · [What's new in 2.0](docs/releases/2.0.0.md) ·
[Report a problem](https://github.com/m17h/Mythra-Code/issues)

![Three attempts at one task side by side: what passed, what failed and what looks risky](docs/guide/images/receipt.png)

## What it does for you

- **Shows proof, not promises.** When an agent finishes, Mythra runs your project's checks and gives you a
  [Receipt](docs/guide/receipts.md): what passed, what changed, and what looks risky.
- **Leaves your files alone until you're ready.** Each thread works in its own copy of your project. Press
  **Land** when you're happy with the work.
- **Tells you who needs you.** The [Inbox](docs/guide/inbox.md) gathers every question, failed check and
  finished piece of work from all your projects.
- **Compares.** Let two models try the same task and see the results side by side, or ask another provider for
  a second opinion.
- **Works through your plan.** Send items from a [checklist](docs/guide/plans.md) to agents, and tick them
  when the work has landed.
- **Lets agents help each other.** Say "have Codex review this when you're done" and Claude arranges it.
- **Keeps an eye on cost.** See [what's left on your plans](docs/guide/usage.md) and what your AI tools used,
  and set a spending limit for API keys.
- **Runs your app** with [one button](docs/guide/run.md), and [listens](docs/guide/voice.md) when you'd rather
  talk than type.

## What you need

- **Windows**, 64-bit. We test on Windows 11. A Mac version is coming.
- **At least one of these**, with your own account:

  | | Works with |
  | --- | --- |
  | Claude Code | A Claude subscription or an Anthropic API key |
  | Codex | A ChatGPT plan or an OpenAI API key |
  | OpenRouter | An OpenRouter API key, with Codex installed |
  | Cursor | Your Cursor account |

- **[Git](https://git-scm.com/downloads)**, so each thread can have its own copy of your project.

## Install

1. Download the file that ends in `setup.exe` from the
   [latest release](https://github.com/m17h/Mythra-Code/releases/latest).
2. Open it. Windows may warn you, because the installer isn't signed with a Windows certificate. Choose
   **More info**, then **Run anyway**. Only do this with a file from that page.
3. Follow [Getting started](docs/guide/getting-started.md).

**Coming from 1.x?** 2.0 installs itself like any other update, but you start fresh: your old threads, settings
and keys don't come along. Read [Coming from 1.x](docs/guide/updates.md#coming-from-1x) first.

## Your data

Your threads and settings stay on your computer, in `C:\Users\<you>\.mythra\code`. API keys are kept in Windows
Credential Manager. There's no Mythra account and no tracking. What you give an agent goes to the provider you
chose. [Privacy and your data](docs/guide/privacy.md) has the details.

## For developers

- [docs/development.md](docs/development.md): setup, commands and layout.
- [AGENTS.md](AGENTS.md): the rules for every agent that works on this repo. Agents, read it first.
- [docs/README.md](docs/README.md): the [plan](docs/rebuild/PLAN.md), specs and decisions.
