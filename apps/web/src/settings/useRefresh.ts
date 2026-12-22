// "Check again": the engine looks at one provider, or at all of them, once per press.
import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { callFailure } from "./data.ts";

export function useRefresh(provider?: EntityOf<"provider">["id"]) {
  const client = useClient();
  const allowed = useCanCall("providers.refresh");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.call(
        "providers.refresh",
        !provider || provider === "unknown" ? {} : { provider },
      );
    } catch (err) {
      setError(callFailure(err));
    } finally {
      setBusy(false);
    }
  }
  return { run: () => void run(), busy, error, allowed };
}
