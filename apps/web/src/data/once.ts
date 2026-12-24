// One call per gesture: while it's on its way, another press does nothing. Its failure is kept in the
// engine's words, and nothing is sent again on its own.
import { CallError } from "@mythra/client";
import { useRef, useState } from "react";

export function useOnce() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run<T>(call: () => Promise<T>): Promise<T | undefined> {
    if (lock.current) return undefined;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      return await call();
    } catch (err) {
      setError(err instanceof CallError ? err.message : String(err));
      return undefined;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error, setError };
}
