# Providers, accounts and API keys

A provider runs the model that does the work. You bring your own subscription or key. Mythra has no account
of its own to sign up for.

## Connect a provider

| Provider | Works with | Set it up |
| --- | --- | --- |
| Claude Code | A Claude subscription or an Anthropic API key | [Install it](https://code.claude.com/docs/en/setup), then sign in from Mythra |
| Codex | A ChatGPT plan or an OpenAI API key | [Install it](https://developers.openai.com/codex/cli), then sign in from Mythra |
| OpenRouter | An OpenRouter API key | Install Codex too, because OpenRouter runs through it. Then save your key in **Settings › Providers** |
| Cursor | Your Cursor account | [Install its command-line tool](https://cursor.com/cli), then sign in from Mythra |

Then open **Settings › Providers** and press **Check all**. A provider that works says **Ready**. If not, it
says why:

- **Not installed**: install the program from the table above.
- **Needs sign-in**: press **Sign in** beside it. See [Sign in, or sign in again](#sign-in-or-sign-in-again).
- **Update needed**: update that program, for Claude Code and Codex in **Settings › Updates**. Mythra needs Claude Code 2.1.326, Codex 0.177.0 and Cursor 2026.08.11,
  or later.

## Sign in, or sign in again

Claude Code, Codex and Cursor each have a sign-in of their own. You start it in Mythra with one click, and you
sign in on the provider's own page in your browser.

- **In Settings › Providers**, a provider that's signed out has **Sign in** beside it. Press a provider to open
  it, and every sign-in it has shows **Sign in again…**, also one that says **Ready**. A sign-in can stop working
  before Mythra can tell.
- **In the setup**, the **Agents** step has the same buttons.
- **In a thread**, when the provider refuses your sign-in, **Sign in** appears under the message. Your message
  isn't sent again by itself: send it again when you're ready.
- **Under the message box**, while the account a thread uses is signed out.

This works for your own sign-in and for [accounts you added](#use-more-than-one-account) alike. Press it and your
browser opens. Mythra waits, then says who you're signed in as. If your browser didn't open, press **Browser
didn't open?**. Your next message uses the new sign-in, and an agent already at work finishes on the one it started
with.

Press **Cancel** and nothing changes: the sign-in you had stays as it was. Mythra never sees your password, never
starts a sign-in by itself, and never signs you out.

**Cursor works a little differently.** It has no **Ask first**, can't take a message in the middle of a
turn, and reports only its plan's monthly usage, on Windows. See
[Cursor](usage.md#cursor) in Usage and limits.

## Pay with your plan or with a key

Claude Code and Codex can use your subscription or an API key. A subscription has limits that reset. A key
costs money for everything you use.

1. Open **Settings › Providers**.
2. Beside the provider, choose **API key** instead of **Sign-in**.
3. Paste your key and press **Save key**. **Get a key** opens the page where you make one.

It counts for new sessions, and Mythra never switches between the two by itself. A
[spending limit](usage.md#set-a-spending-limit) keeps the cost in check.

Keys are kept in your computer's own keychain, not in Mythra's files. See
[Privacy and your data](privacy.md#api-keys).

## Use more than one account

You can add several sign-ins for Claude Code and for Codex, such as one for work and one of your own.

1. In **Settings › Providers**, press the provider to open it, then press **Add account**.
2. Give it a name, such as Work, and press **Add and sign in**.
3. Sign in on the page that opens.

Adding an account leaves the sign-in you already had as it is. Mythra never signs anyone out.

With two or more accounts, you choose one under the message box. To change which one new threads start on,
press ⋯ beside the account and choose **Use for new threads**.

## When a plan reaches its limit

![A stopped thread, with a button to continue on another account](images/continue-on-account.png)

The thread stops and tells you when you can go on. Wait, or press **Continue on** with the name of your other
account.

**Mythra never switches accounts by itself.** You choose, every time.

- With Claude Code, the conversation moves along. The first turn reads it all again, so it uses more than
  usual.
- With Codex, the agent on the other account starts from a written briefing of the conversation.

Your providers' own rules about accounts and limits still apply.
