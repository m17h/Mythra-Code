# 0009: Codex's Ask first works like Claude's: no sandbox, and what you allow can act anywhere

- Status: accepted
- Decided by: Morgan, 2026-12-20
- Changes: the Codex Ask first mapping (`packages/provider-codex/src/config.ts`), "What each Access
  level allows" in [codex.md](../providers/codex.md) (new quirk CODEX-060), and the Access picker's
  footnote ([primitives.md](../design/system/primitives.md)). Read only, Edit files and Full access
  don't change.

## What Morgan said

Codex's Ask first was `approvalPolicy: untrusted` with a `workspaceWrite` sandbox, so a command
Morgan approved still ran inside the sandbox and failed if it wrote outside the project. Told that,
Morgan said:

"That's not good.. it should be closer to Claude in that regard bc users will be frustrated if it is
unable to work outside the project folder and they don't know why."

## Decision

1. **Codex's Ask first has no sandbox,** like Claude Code's Ask first. It sends
   `approvalPolicy: untrusted` with `sandbox: danger-full-access` on `thread/start` and
   `thread/resume`, and `sandboxPolicy: { type: "dangerFullAccess" }` on every `turn/start`.
   - Codex still asks before every edit, inside the project too, and before every command its rules
     don't allow.
   - What the user allows runs with their account's full access, inside or outside the project,
     network included.
2. **The adapter reports Ask first's `enforcement` as `approvalOnly`.** Read only and Edit files stay
   `osSandbox`, and Full access stays `none`. The Access picker's footnote says which levels have a
   sandbox when they differ. For Codex it starts: "Ask first has no sandbox: what you allow can act
   anywhere your account can."
3. **The other levels stay as they are.** Edit files keeps its sandbox, and Codex asks when it wants
   to run something outside it. The writable-root guard (CODEX-032) now applies only to Edit files,
   so an Ask first thread in the home folder is no longer refused.

## Why this setting

Checked on the real `codex app-server` (codex-cli 0.177.1, Windows 11, Morgan's ChatGPT sign-in,
2026-12-20), with small turns in throwaway folders under `%LOCALAPPDATA%\mythra-dev\spikes`:

- **Old mapping** (`untrusted` + `workspaceWrite`): Codex asked before
  `New-Item -ItemType File -Path '<a folder outside the project>\from-codex.txt'`, Mythra allowed
  it, and the command ran in the sandbox anyway. It failed with "Access to the path ... is denied"
  (exit 1), and Codex didn't try again outside the sandbox.
- **New mapping** (`untrusted` + `dangerFullAccess`): Codex asked before an `apply_patch` edit inside
  the project and before the same `New-Item`. Both were allowed, and both files were made. The
  recording is `packages/provider-codex/fixtures/codex/askfirst.jsonl`.
- **Reads:** with either mapping, Codex asked before a plain `Get-Content README.txt`. On Windows,
  Ask first asks before reads too. That isn't new, and it errs on the side of asking.

Other options, and why they don't fit:

- **A `granular` approval policy** (T3 Code's full-access mode uses one). Its options only choose which
  kinds of prompt may reach the user: sandbox escalations, rule prompts, skill scripts, permission
  requests and MCP elicitations. None of them asks before every edit, so it can't be Ask first. It
  wasn't run live.
- **Keeping the sandbox and lifting it per approval.** An approval answer can't do that. A command
  approval takes `accept`, `acceptForSession`, `acceptWithExecpolicyAmendment`,
  `applyNetworkPolicyAmendment`, `decline` or `cancel`. The amendment saves a rule in the user's own
  Codex rules, which their terminal Codex reads too (CODEX-040). Only the model can ask to run a command
  unsandboxed (`sandbox_permissions: "require_escalated"` on `exec_command`). Nothing makes it do so,
  and in the probe it didn't.

## What it rules out

- In Ask first, the user's approval is the only check on a Codex command or edit, as with Claude.
  The approval card names the command and its folder, or the files an edit changes.
- A parent agent that approves a Codex sub-agent's command in Ask first lets it act anywhere too.
  The rules in [0006](0006-subagent-approvals-go-to-the-parent.md) don't change, and the same was
  already true of Claude sub-agents.
- Codex may still add a trust entry for the project to the user's `config.toml` after an allowed edit
  or command (CODEX-048), as it did before.
