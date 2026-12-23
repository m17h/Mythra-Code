// What the user terminal and an account's sign-in both do with their pty.
import type { TerminalManager } from "@mythra/exec";
import type { Outputs } from "./outputs.ts";

/** `terminal.input` or `terminal.resize` for the pty, dropped when it's gone. */
export function streamToPty(
  manager: TerminalManager,
  ptyId: string | null | undefined,
  method: string,
  params: unknown,
): void {
  const p = params as { data?: string; cols?: number; rows?: number };
  if (!ptyId) return;
  if (method === "terminal.input" && p.data !== undefined) manager.input(ptyId, p.data);
  else if (method === "terminal.resize" && p.cols && p.rows) manager.resize(ptyId, p.cols, p.rows);
}

/** A late reader of the output gets the pty's scrollback, its last `max` bytes. */
export const ptyReader = (
  manager: TerminalManager,
  ptyId: string,
): Parameters<Outputs["attachReader"]>[1] => ({
  tail: (max) => {
    const b = manager.scrollback(ptyId);
    const buf = Buffer.from(b.text, "utf8");
    const text = buf.length > max ? buf.subarray(buf.length - max).toString("utf8") : b.text;
    return { text, size: b.size, retainedFrom: b.retainedFrom };
  },
});
