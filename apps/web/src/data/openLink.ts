// Opening a web address in the user's browser (`host.openUrl`). `notOpened` is why the last press
// didn't, in the engine's words: show it with `NotOpened`, so the press never just does nothing.
import { useCanCall } from "./commands.ts";
import { useClient } from "./hooks.ts";
import { useOnce } from "./once.ts";

export function useOpenLink() {
  const client = useClient();
  const allowed = useCanCall("host.openUrl");
  const once = useOnce();
  const open = (url: string) => void once.run(() => client.call("host.openUrl", { url }));
  return { allowed, open, notOpened: once.error };
}
