// Make the state folder user-only, at every start (0001 §2.7).
//
// Inherited ACLs aren't user-only on Windows: %LOCALAPPDATA% passes down CodexSandboxUsers:(RX), and
// Codex's sandbox setup adds an explicit ACE to ~/.mythra. That would let any Codex sandbox account
// read engine.json's bootstrap secret. `mythra-spawn --secure-dir` sets a protected DACL (SYSTEM and
// the current user only, inheritance removed), and it runs every start because the sandbox setup can
// re-add its ACE. Elsewhere a 0700 mode is enough.
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync } from "node:fs";

export type SecureDir = (dir: string) => Promise<void>;

/** Uses `mythra-spawn` on Windows. Rejects if the folder could not be secured. */
export function secureDirWith(
  helperPath: string | null,
  platform: NodeJS.Platform = process.platform,
): SecureDir {
  return async (dir) => {
    mkdirSync(dir, { recursive: true });
    if (platform !== "win32") {
      chmodSync(dir, 0o700);
      return;
    }
    if (!helperPath || !existsSync(helperPath)) {
      throw new Error(`mythra-spawn not found${helperPath ? ` at ${helperPath}` : ""}`);
    }
    await new Promise<void>((done, fail) => {
      execFile(
        helperPath,
        ["--secure-dir", dir],
        { windowsHide: true, timeout: 5_000 },
        (err, _stdout, stderr) => {
          if (err) fail(new Error(`mythra-spawn --secure-dir failed: ${stderr.trim() || err}`));
          else done();
        },
      );
    });
  };
}
