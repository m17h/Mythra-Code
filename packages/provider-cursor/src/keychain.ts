// macOS: Cursor's saved sign-in is in the login keychain, not in a file.
import type { ProcessLauncher } from "@mythra/provider-kit";

const LIMIT_MS = 3_000;

/**
 * `hasStoredApiKey` for the keychain: whether an API key is saved there. It asks for the entry's
 * description only, never for the key (that would take `-g` or `-w`), so macOS asks the user nothing.
 * No answer is a no: Cursor asks the same way and wouldn't find the key either.
 * quirk: CURSOR-004
 */
export async function keychainHasApiKey(
  homeDir: string,
  launcher: ProcessLauncher,
): Promise<boolean> {
  const proc = launcher.spawn({
    command: "/usr/bin/security",
    args: ["find-generic-password", "-a", "cursor-user", "-s", "cursor-api-key"],
    cwd: "/",
    // The keychain is looked for in the home folder.
    env: { HOME: homeDir },
  });
  proc.endInput();
  const timer = setTimeout(() => proc.kill(), LIMIT_MS);
  const { code } = await proc.exited;
  clearTimeout(timer);
  return code === 0;
}
