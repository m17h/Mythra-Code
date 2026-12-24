// Signs an updater artifact with Tauri's own signer. The version goes into the signed comment, so an
// updater can tell which release a signature belongs to (`requireSignedVersion`).
import { homedir } from "node:os";
import { join } from "node:path";
import { tauriBin } from "../../apps/desktop/scripts/desktop.mjs";

const LIMIT_MS = 2 * 60_000;

/**
 * The real Windows updater key: a file, and its password in a DPAPI file only this Windows account
 * can read. It has signed every 1.x Windows release, and it's the only key 1.x installs trust.
 */
export function windowsUpdaterKey() {
  const dir = join(homedir(), ".tauri");
  return {
    path: join(dir, "openkiwi-windows-updater.key"),
    passwordFile: join(dir, "openkiwi-windows-updater-password.xml"),
  };
}

/**
 * The real Mac updater key: a file, and its password in the login keychain. It has signed every 1.x Mac
 * release. Over SSH the keychain has to be unlocked first, in the same session.
 */
export const macUpdaterKey = () => ({
  path: join(homedir(), ".tauri", "openkiwi-updater.key"),
  keychainItem: "com.openkiwi.updater-signing",
});

// The same for the Mac's: the password exists only in this shell, which becomes the signer.
const SIGN_WITH_KEYCHAIN_PASSWORD = `
TAURI_SIGNING_PRIVATE_KEY_PASSWORD=$(/usr/bin/security find-generic-password -a "$(id -un)" -s "$MYTHRA_SIGN_KEYCHAIN_ITEM" -w) || exit 1
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD
exec "$MYTHRA_SIGN_NODE" "$MYTHRA_SIGN_TAURI" signer sign --app-version "$MYTHRA_SIGN_VERSION" "$MYTHRA_SIGN_FILE"
`;

// Reads the password inside PowerShell and starts the signer from there, so it exists only in those
// two processes: never in ours, on a command line, or in a log.
const SIGN_WITH_DPAPI_PASSWORD = `
$ErrorActionPreference = 'Stop'
$secret = Import-Clixml -LiteralPath $env:MYTHRA_SIGN_PASSWORD_FILE
$chars = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try { $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($chars) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($chars) }
& $env:MYTHRA_SIGN_NODE $env:MYTHRA_SIGN_TAURI signer sign --app-version $env:MYTHRA_SIGN_VERSION $env:MYTHRA_SIGN_FILE
exit $LASTEXITCODE
`;

/**
 * Writes `<file>.sig` next to `file`.
 * @param {ReturnType<typeof import("../lib/steps.mjs").createSteps>} steps
 * @param {{ path: string, passwordFile: string } | { path: string, keychainItem: string } |
 *         { path: string, password: string }} key
 */
export async function signFile(steps, file, version, key) {
  const { TAURI_SIGNING_PRIVATE_KEY: _, PSModulePath: __, ...env } = process.env;
  env.TAURI_SIGNING_PRIVATE_KEY_PATH = key.path;
  const name = `sign ${version}`;
  if ("password" in key) {
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = key.password;
    const args = [tauriBin(), "signer", "sign", "--app-version", version, file];
    await steps.run(name, process.execPath, args, { env, limitMs: LIMIT_MS });
    return `${file}.sig`;
  }
  env.MYTHRA_SIGN_NODE = process.execPath;
  env.MYTHRA_SIGN_TAURI = tauriBin();
  env.MYTHRA_SIGN_VERSION = version;
  env.MYTHRA_SIGN_FILE = file;
  if ("keychainItem" in key) {
    env.MYTHRA_SIGN_KEYCHAIN_ITEM = key.keychainItem;
    const args = ["-c", SIGN_WITH_KEYCHAIN_PASSWORD];
    await steps.run(name, "/bin/sh", args, { env, limitMs: LIMIT_MS });
  } else {
    env.MYTHRA_SIGN_PASSWORD_FILE = key.passwordFile;
    const args = ["-NoProfile", "-NonInteractive", "-Command", SIGN_WITH_DPAPI_PASSWORD];
    await steps.run(name, "powershell.exe", args, { env, limitMs: LIMIT_MS });
  }
  return `${file}.sig`;
}
