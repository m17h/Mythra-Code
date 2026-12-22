# Privacy and your data

Mythra keeps your work on your own computer. There's no Mythra account, and the app doesn't track you.

## What leaves your computer

| What | Where it goes | When |
| --- | --- | --- |
| Your messages, and what the agent reads in your files | The provider you chose | While an agent works |
| Your first message in a thread | The provider that writes the thread's title | Once per thread. To turn it off, use **Name new threads for me** in **Settings › General** |
| Your voice | OpenAI or OpenRouter, whichever key you saved | Only when you dictate |
| Your API key | The provider it belongs to | When you save it, and when it's used |
| Your changes | GitHub | Only when you choose **Push and open a pull request** |

Mythra also asks GitHub whether there's a new version, and your providers which models they have and how much
is left on your plan or key. Nothing of your work goes along with those questions.

Good to know:

- Claude Code, Codex and Cursor are programs of the providers themselves. Their own privacy rules apply, and
  they keep their own records on your computer.
- Agents can use the internet, for example to look something up or install a package.
- With OpenRouter, a few technical details go along, such as the path of your project folder.

## Where your data is

| What | Where |
| --- | --- |
| Threads, settings and logs | `C:\Users\<you>\.mythra\code` |
| The copies of your projects that threads work in | `C:\Users\<you>\.mythra\code-worktrees` |
| Snapshots of your files, for Undo and the Receipt | In each project's own Git data, its `.git` folder |
| Files from chats | `C:\Users\<you>\.mythra\code-chats` |
| Accounts you added | `C:\Users\<you>\.mythra\code-accounts` |
| The window's own files | `C:\Users\<you>\AppData\Local\com.kiwi.harness` |

Settings you share with everyone on a project are in the project itself, in `.mythra\project.json`.

## API keys

Your keys are in Windows Credential Manager, the safe place Windows has for passwords. They're not in Mythra's
files, and Mythra never shows a saved key again. To take one out, press **Remove key** in
**Settings › Providers**.

An agent with **Full access** can do anything your own account can, on your whole computer. Give it only to
work you trust.

## Delete your data

Removing a thread takes it out of Mythra and deletes its copy of your project. The text of the conversation
stays in Mythra's own files until you delete those.

To delete everything:

1. In Mythra, press **Edit** beside **Projects**, then **Select all** and **Remove**. Mythra warns you about
   changes nobody kept. Your own project folders stay.
2. In **Settings › Providers**, remove your API keys and the accounts you added.
3. Quit Mythra.
4. Open `C:\Users\<you>\.mythra` and delete the folders whose names start with `code`. Leave the others. A
   folder called `library`, for example, belongs to Agent Relay.

What's left then is the snapshots in your projects' Git data. Git doesn't list them among your branches.
