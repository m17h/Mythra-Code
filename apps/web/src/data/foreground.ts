// What the engine opens for the user (the editor, File Explorer, the browser) must come in front of
// Mythra. Windows only lets the program the user is in decide that, and that's the desktop shell, not
// the engine: so the shell gives its permission just before the engine is asked.
import type { MythraClient } from "@mythra/client";
import { type MethodName, SHELL_COMMANDS } from "@mythra/protocol";

const OPENS_A_WINDOW: ReadonlySet<MethodName> = new Set<MethodName>([
  "host.openUrl",
  "host.openInEditor",
  "host.reveal",
  // Both sign-ins open the provider's page in the browser.
  "github.signIn",
  "accounts.signIn",
]);

/** The client, asking the shell first for each call that opens a window. */
export function openingInFront(
  client: MythraClient,
  invoke: (command: string) => Promise<unknown>,
): MythraClient {
  return {
    ...client,
    async call(method, args, options) {
      // Without it the window still opens, perhaps behind Mythra.
      if (OPENS_A_WINDOW.has(method)) {
        await invoke(SHELL_COMMANDS.allowForeground).catch(() => {});
      }
      return client.call(method, args, options);
    },
  };
}
