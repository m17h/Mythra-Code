// Updating the user's Claude Code (Settings › Updates), the way it was installed: `claude update`
// for its own installer's, else npm, Homebrew or WinGet. Mythra itself only reads: the release
// channel from the user's settings, and that channel's newest version from the page the updater reads.
// quirk: CLAUDE-083, CLAUDE-084
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  brewMethod,
  type DetectContext,
  explainInstaller,
  type InstalledProgram,
  type InstallMethod,
  type MethodContext,
  npmMethod,
  pathForMatch,
  realPath,
  type UpdateSupport,
  versionAt,
  wingetMethod,
} from "@mythra/provider-kit";
import { claudeAccounts } from "./accounts.ts";
import type { ResolvedBinary } from "./binary.ts";
import { buildClaudeEnv } from "./env.ts";

const RELEASES = "https://downloads.claude.ai/claude-code-releases";
const PACKAGE = "@anthropic-ai/claude-code";
const NAME = "Claude Code";

export type ClaudeChannel = "latest" | "stable";

/** The channel `claude update` follows: `autoUpdatesChannel` in the user's settings. Only read. */
export function claudeChannel(configDir: string): ClaudeChannel {
  try {
    const s = JSON.parse(readFileSync(join(configDir, "settings.json"), "utf8"));
    return s?.autoUpdatesChannel === "stable" ? "stable" : "latest";
  } catch {
    return "latest";
  }
}

const newest = (channel: ClaudeChannel) => (get: typeof fetch) =>
  versionAt(get, `${RELEASES}/${channel}`);

function methodOf(
  bin: ResolvedBinary,
  o: MethodContext,
  channel: ClaudeChannel,
): InstallMethod | null {
  if (bin.source === "custom") return null;
  const at = pathForMatch(bin.path, o.platform);
  const native =
    /\/\.local\/bin\/claude(?:\.exe)?$/.test(at) &&
    (o.platform === "win32" || o.real.includes("/claude/versions/"));
  if (native) {
    return {
      method: "Its own installer",
      run: {
        command: { kind: "argv", file: bin.path, args: ["update"] },
        env: o.env,
        cwd: o.homeDir,
      },
      command: "claude update",
      note: null,
      // Each version is a file of its own, and the launcher is swapped at the end. quirk: CLAUDE-083
      sideBySide: true,
      latest: newest(channel),
    };
  }
  return (
    npmMethod(o, PACKAGE, channel) ??
    brewMethod(o, ["claude-code", "claude-code@latest"]) ??
    wingetMethod(o, "Anthropic.ClaudeCode", newest("latest"))
  );
}

export function installedClaude(
  bin: ResolvedBinary,
  o: Omit<MethodContext, "real"> & { configDir: string },
): InstalledProgram {
  const channel = claudeChannel(o.configDir);
  const method = methodOf(bin, { ...o, real: realPath(bin.path) }, channel);
  const base = { path: bin.path, version: bin.version };
  if (method) return { ...base, ...method };
  const custom = bin.source === "custom";
  return {
    ...base,
    method: custom ? "Chosen by MYTHRA_CODE_CLAUDE_PATH" : `In ${dirname(bin.path)}`,
    run: null,
    command: null,
    note: "Mythra can't tell how this one was installed. Update it the way you installed it.",
    sideBySide: false,
    latest: newest(channel),
  };
}

/** What `claude update` says when it can't, in plain words. quirk: CLAUDE-084 */
function explain(log: string): string | null {
  if (/another claude process is (?:updating|running)/i.test(log)) {
    return "Another Claude Code is updating right now. Try again in a minute.";
  }
  if (/no permission to install the update/i.test(log)) {
    return "This account may not change the folder Claude Code is installed in.";
  }
  if (/updates are disabled by your administrator/i.test(log)) {
    return "An administrator turned Claude Code's updates off on this computer.";
  }
  return explainInstaller(log, NAME);
}

export function claudeUpdates(
  find: (ctx: DetectContext) => Promise<ResolvedBinary | null>,
  platform: NodeJS.Platform,
): UpdateSupport {
  return {
    program: "claude",
    async inspect(ctx) {
      const bin = await find(ctx);
      if (!bin) return null;
      const { env: parent, homeDir } = ctx;
      const binaryDir = dirname(bin.path);
      const env = buildClaudeEnv({ parent, homeDir, binaryDir, billing: "subscription", platform });
      const configDir = claudeAccounts.mainHome(parent, homeDir);
      return installedClaude(bin, { platform, parent, env, homeDir, configDir });
    },
    explain,
    // It can stay open for most of a minute after this line. quirk: CLAUDE-088
    finished: (log) => /^Successfully updated from \S+ to version \S/m.test(log),
  };
}
