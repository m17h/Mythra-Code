// Updating the user's Codex (Settings › Updates), the way it was installed: `codex update` for its
// own installer's, else npm, Homebrew or WinGet. Never `codex update` for those: it learns how it was
// installed from a variable only npm's launcher sets, and Mythra runs the program behind it.
// quirk: CODEX-074, CODEX-075
import { posix, win32 } from "node:path";
import {
  brewMethod,
  buildProviderEnv,
  explainInstaller,
  guiPath,
  type InstalledProgram,
  type InstallMethod,
  type MethodContext,
  npmMethod,
  pathForMatch,
  pathKey,
  realPath,
  type UpdateSupport,
  versionAt,
  wingetMethod,
} from "@mythra/provider-kit";
import { type FoundCodex, findCodex } from "./discovery.ts";

const CHANNEL = "https://releases.openai.com/codex/channels/latest";
const PACKAGE = "@openai/codex";

/** What `codex update` and npm get: no credentials, and where the user's own Codex lives. */
function updateEnv(
  parent: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  platform: NodeJS.Platform,
): Record<string, string> {
  const key = pathKey(parent, platform);
  return buildProviderEnv({
    parent,
    allow: ["CODEX_HOME", "CODEX_INSTALL_DIR"],
    platform,
    set: { [key]: guiPath({ inherited: parent[key], platform, env: parent, homeDir }) },
  });
}

/** `rust-v0.179.0` in the release the installer would take. */
const newest = (get: typeof fetch) => versionAt(get, CHANNEL, "tag_name");

function methodOf(found: FoundCodex, o: MethodContext): InstallMethod | null {
  if (found.source === "override") return null;
  if (found.source === "macApp") {
    return {
      method: "The ChatGPT app",
      run: null,
      command: null,
      note: "It comes with the ChatGPT app and updates with it.",
      sideBySide: true,
      latest: newest,
    };
  }
  if (/\/packages\/standalone\/(?:releases|current)\//.test(pathForMatch(o.real, o.platform))) {
    const dir = (o.platform === "win32" ? win32 : posix).dirname(found.path);
    const key = pathKey(o.env, o.platform);
    const sep = o.platform === "win32" ? ";" : ":";
    return {
      method: "Its own installer",
      run: {
        command: { kind: "argv", file: found.path, args: ["update"] },
        // First on PATH, or the installer puts it there for good when another Codex is.
        // quirk: CODEX-074
        env: { ...o.env, [key]: `${dir}${sep}${o.env[key] ?? ""}`, CODEX_NON_INTERACTIVE: "1" },
        cwd: o.homeDir,
      },
      command: "codex update",
      note: null,
      // A folder per release; the link to it moves at the end. quirk: CODEX-074
      sideBySide: true,
      latest: newest,
    };
  }
  return (
    npmMethod(o, PACKAGE) ?? brewMethod(o, ["codex"]) ?? wingetMethod(o, "OpenAI.Codex", newest)
  );
}

export function installedCodex(
  found: FoundCodex,
  o: Omit<MethodContext, "real">,
): InstalledProgram {
  const method = methodOf(found, { ...o, real: realPath(found.path) });
  const base = { path: found.path, version: found.version };
  if (method) return { ...base, ...method };
  const dir = (o.platform === "win32" ? win32 : posix).dirname(found.path);
  return {
    ...base,
    method: found.source === "override" ? "Chosen by MYTHRA_CODE_CODEX_PATH" : `In ${dir}`,
    run: null,
    command: null,
    note: "Mythra can't tell how this one was installed. Update it the way you installed it.",
    sideBySide: false,
    latest: newest,
  };
}

/** What `codex update` and its installer say when they can't, in plain words. quirk: CODEX-075 */
function explain(log: string): string | null {
  if (/could not detect the codex installation method/i.test(log)) {
    return "Codex couldn't tell how it was installed. Update it the way you installed it.";
  }
  if (/checksum|digest .*(?:mismatch|did not match)/i.test(log)) {
    return "The download didn't match its checksum, so nothing was installed. Try again.";
  }
  return explainInstaller(log, "Codex");
}

export function codexUpdates(o: {
  homeDir: string;
  platform: NodeJS.Platform;
  release: () => Promise<void>;
}): UpdateSupport {
  const { homeDir, platform } = o;
  return {
    program: "codex",
    async inspect(ctx) {
      const { env: parent, launcher, startMs } = ctx;
      const limit = startMs === undefined ? {} : { timeoutMs: startMs };
      const found = await findCodex({ env: parent, launcher, homeDir, platform, ...limit });
      if (!found || "error" in found) return null;
      const env = updateEnv(ctx.env, homeDir, platform);
      return installedCodex(found, { platform, parent: ctx.env, env, homeDir });
    },
    release: o.release,
    explain,
  };
}
