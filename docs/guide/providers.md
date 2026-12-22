# Providers, accounts and API keys

A provider runs the model that does the work. You bring your own subscription or key. Mythra has no account
of its own to sign up for.

## Connect a provider

| Provider | Works with | Set it up |
| --- | --- | --- |
| Claude Code | A Claude subscription or an Anthropic API key | [Install it](https://code.claude.com/docs/en/setup), then run `claude auth login` |
| Codex | A ChatGPT plan or an OpenAI API key | [Install it](https://developers.openai.com/codex/cli), then run `codex login` |
| OpenRouter | An OpenRouter API key | Install Codex too, because OpenRouter runs through it. Then save your key in **Settings › Providers** |
| Cursor | Your Cursor account | [Install its command-line tool](https://cursor.com/cli), then run `cursor-agent login` |

Then open **Settings › Providers** and press **Check all**. A provider that works says **Ready**. If not, it
says why:

- **Not installed**: install the program from the table above.
- **Needs sign-in**: run its sign-in command again.
- **Update needed**: update that program, for Claude Code and Codex in **Settings › Updates**. Mythra needs Claude Code 2.1.326, Codex 0.177.0 and Cursor 2026.08.11,
  or later.

**Cursor works a little differently.** It has no **Ask first**, can't take a message in the middle of a
turn, and doesn't report how much you've used.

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

The sign-in you already had stays exactly as it is. Mythra never changes it or signs it out.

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
