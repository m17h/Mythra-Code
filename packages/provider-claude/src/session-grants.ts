// "Allow for this session" across a resume. Claude Code keeps what was allowed in its process only,
// so Mythra keeps the rules, folders and mode it gave, and a resumed process gets exactly those back
// before the first message. Claude Code then decides as before: what it asks about in spite of a
// rule, it still asks. quirk: CLAUDE-093
import type { PermissionUpdate, Query } from "@anthropic-ai/claude-agent-sdk";
import type { CanUseToolRequest } from "./permissions.ts";

const MODE = "mode:acceptEdits";
const RULE = "rule:";
const FOLDER = "folder:";

/**
 * A rule as settings write it: `Bash(npm run *)`. Backslashes and parentheses in it are escaped.
 * Null for one that would read as the whole tool there: it must never cover more than before.
 */
function ruleText({ toolName, ruleContent }: { toolName: string; ruleContent?: string }) {
  if (ruleContent === undefined) return toolName;
  if (/^[:*\s]*$/.test(ruleContent)) return null;
  return `${toolName}(${ruleContent.replace(/[\\()]/g, "\\$&")})`;
}

/** What allowing `req` for the session gives, as strings to keep. Unknown kinds are left out. */
export function grantsOf(req: CanUseToolRequest): string[] {
  const updates = (req.permission_suggestions ?? []) as PermissionUpdate[];
  return updates.flatMap((u) => {
    if (u.type === "addRules" && u.behavior === "allow") {
      return u.rules.flatMap((r) => ruleText(r) ?? []).map((r) => RULE + r);
    }
    if (u.type === "addDirectories") return u.directories.map((d) => FOLDER + d);
    return u.type === "setMode" && u.mode === "acceptEdits" ? [MODE] : [];
  });
}

/**
 * Gives them back to a resumed process. In the flag settings, which last as long as the process and
 * touch no file. What Claude Code refuses is asked again.
 */
export async function restoreGrants(
  q: Pick<Query, "applyFlagSettings" | "setPermissionMode">,
  grants: readonly string[],
): Promise<void> {
  const having = (kind: string) =>
    grants.flatMap((g) => (g.startsWith(kind) ? [g.slice(kind.length)] : []));
  const allow = having(RULE);
  const additionalDirectories = having(FOLDER);
  if (allow.length || additionalDirectories.length) {
    await q.applyFlagSettings({ permissions: { allow, additionalDirectories } }).catch(() => {});
  }
  if (grants.includes(MODE)) await q.setPermissionMode("acceptEdits").catch(() => {});
}
