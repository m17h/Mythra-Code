// What isn't on screen when the app opens can load a little later: Settings and a project's page. It's
// there long before anyone gets to it, and the first page doesn't wait for it.
import { useEffect, useState } from "react";

const AFTER_MS = 1_000;

/** False while the app is opening, then true for good. */
export function useSettled(): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return settled;
}
