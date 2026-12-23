import type { MythraClient } from "@mythra/client";
import { useEffect, useState } from "react";
import type { TerminalInfo } from "./terminals.ts";

/**
 * The way to terminals.ts, which brings xterm with it: a fifth of the app's first script, for a panel
 * most windows never open. It loads with the first terminal; import only types from it elsewhere.
 */
type Terminals = typeof import("./terminals.ts");
let loaded: Terminals | null = null;

/** Starts loading xterm. Call it as a terminal is asked for, so it's there when the shell is. */
export async function loadTerminals(): Promise<Terminals> {
  loaded ??= await import("./terminals.ts");
  return loaded;
}

/** The terminal's host; null until xterm has loaded. */
export function useTerminalHost(client: MythraClient, info: TerminalInfo) {
  const [ready, setReady] = useState(loaded);
  useEffect(() => {
    if (ready) return;
    let live = true;
    void loadTerminals().then((m) => live && setReady(m));
    return () => {
      live = false;
    };
  }, [ready]);
  return ready?.hostFor(client, info) ?? null;
}

// Nothing to dispose or repaint before the first terminal.
export const disposeHost = (terminalId: string) => loaded?.disposeHost(terminalId);
export const rethemeAll = (from: Element) => loaded?.rethemeAll(from);
