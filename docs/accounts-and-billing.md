# Accounts, billing and credentials

The README covers what you need for each provider. This page holds the details:
how each runtime connects, how billing choices behave, and where credentials live.

## How each provider connects

- **OpenAI** uses the official Codex App Server and its browser or API-key
  sign-in. Mythra Code gives Codex its own isolated home, separate from your
  normal `~/.codex` state.
- **Claude** uses the local Claude Code headless runtime (`claude -p` and the
  Agent SDK). Subscription turns ignore API-key and alternate-cloud environment
  overrides. API turns receive only the key you saved for Claude.
- **Cursor** uses Cursor's ACP interface and the model catalog your account has.
- **OpenRouter** uses its Responses-compatible endpoint through Codex App
  Server. Model and tool support depend on the route.
- **LM Studio** uses a Responses-compatible local model through Codex App
  Server. The default address is `http://127.0.0.1:1234/v1`. A trusted remote
  server with an optional token also works.

Mythra Code does not bundle Codex. It looks for the Codex CLI and also
recognizes the runtime that ships with ChatGPT for macOS. Claude and Cursor use
their own runtimes for chats and agent-only workflow steps. Shell-command
workflow steps use Codex.

Model pickers read the live provider catalogs, so new models appear without an
app update. Reasoning levels and Fast/priority depend on the model and account.
Choosing a model or effort changes the real request, not only the label.

## Subscription or API key

For OpenAI and Claude you choose **Subscription** or **API key** in
**Settings → Models & accounts**. Only the chosen method is used:

- Missing credentials, used-up limits or credits, and provider errors never
  switch you to the other method.
- Saving a key while Subscription is selected does not turn on API billing.
- Billing and key changes apply at once. Settings **Cancel** does not undo them.
- A change is refused while that runtime has active work, including sub-agents
  and background title, learning and discovery requests.
- Chat keys are separate from voice-input keys.

Sub-agents and background features bill the account configured for them, which
can differ from the main conversation's account.

### OpenAI

**Connect saved key** replaces the ChatGPT sign-in in Mythra Code's private
Codex profile. Going back to Subscription may need a browser sign-in again.
Codex keeps its own copy of a connected key in the system credential store
until you remove the key in Mythra Code or sign in with ChatGPT again. Switching
back to Subscription alone does not delete it.

ChatGPT subscription usage is not OpenAI API credit.

### Claude

Claude subscription sign-in opens your browser. **Cancel sign-in** in Models &
accounts stops the wait.

Choosing API billing leaves your Claude Code subscription login as it is, so
switching back reuses it while it is still valid.

Max and Team subscriber credits apply only when linked to the Console
organization that owns the key. Anthropic
[explains credit eligibility and exclusions](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-and-team-plans).

### API billing in general

API billing does not need a paid chat subscription. It does need the provider's
runtime, a valid key, supported models and API credit. Some subscription-only
provider services do not work with API sign-in.

The provider dashboard is the source of truth for balances and charges.
[Spending limits](features/spending.md) can pause new API-key turns on this
computer based on estimates. They cannot enforce a provider billing cap. If someone
else uses your key, give them a dedicated key or workspace and set a spending
limit with the provider.

## Credentials

- API keys saved by Mythra Code go in the operating system's credential store.
- GitHub sign-in is managed by the GitHub CLI (`gh`).
- OpenAI uses Mythra Code's isolated Codex home. Claude and Cursor manage their
  own subscription sign-ins.

Commands and MCP servers run on your computer with the permissions you chose.
Claude's API key is passed to its runtime environment, and agents with command
access can use credential-aware tools on the computer. Only enable tools you
trust.
