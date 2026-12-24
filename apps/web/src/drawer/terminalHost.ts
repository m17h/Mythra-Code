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

/** The terminal's insets (`.termBody`) and the 14 px xterm keeps for its scrollbar. */
const ASIDE = { width: 24 + 14, height: 12 };

/**
 * The size a new terminal opens at: the one it's fitted to a moment later. A shell that starts wider
 * than its window wraps its first line, and zsh then leaves a stray "%" above the first prompt.
 */
export function openingSize(body: HTMLElement | null | undefined): { cols: number; rows: number } {
  const root = getComputedStyle(document.documentElement);
  const size = Number.parseFloat(root.getPropertyValue("--text-code-size")) || 13;
  const pen = document.createElement("canvas").getContext("2d");
  if (pen) pen.font = `${size}px ${root.getPropertyValue("--font-mono").trim() || "monospace"}`;
  const cell = pen?.measureText("0").width || size * 0.6;
  const cols = Math.floor(((body?.clientWidth ?? 800) - ASIDE.width) / cell);
  const rows = Math.floor(((body?.clientHeight ?? 240) - ASIDE.height) / (size * 1.6));
  return { cols: Math.min(500, Math.max(20, cols)), rows: Math.min(200, Math.max(5, rows)) };
}
