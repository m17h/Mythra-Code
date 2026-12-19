import { type CallArgs, CallError, type CallOptions, selectConnection } from "@mythra/client";
import { type CommandName, requiredScope } from "@mythra/protocol";
import { useRef, useState } from "react";
import { useClient, useSelector } from "./hooks.ts";

export function useCanCall(method: CommandName) {
  const { phase, hello } = useSelector(selectConnection);
  return phase === "ready" && hello?.principal.scopes.includes(requiredScope(method)) === true;
}

// One command per gesture. Only @mythra/client can recover a lost reply with
// the original UUID and identical payload (protocol §4.1).
export function useCommand<M extends CommandName>(method: M) {
  const client = useClient();
  const allowed = useCanCall(method);
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function run(args: CallArgs<M>, options: Pick<CallOptions, "expectRev"> = {}) {
    if (!allowed || lock.current) return;
    lock.current = true;
    setPending(true);
    setError(undefined);
    try {
      return await client.call(method, args, options);
    } catch (err) {
      setError(err instanceof CallError ? `${err.code} · ${err.message}` : String(err));
      return;
    } finally {
      setPending(false);
      lock.current = false;
    }
  }
  return { run, error, pending, disabled: pending || !allowed };
}
