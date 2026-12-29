// A terminal nobody sees, for the little a provider's program shows on its screen and says nowhere else
// (Cursor's `/usage`). The engine opens it, as it opens every process; the adapter knows what to type and
// what the screen means. Whatever opens one closes it.

export interface HiddenTerminal {
  /** What the screen shows now, line by line. */
  lines(): string[];
  type(text: string): void;
  /** Resolves true once `test` holds for the screen; false if the program ended or `signal` did first. */
  until(test: (lines: string[]) => boolean, signal: AbortSignal): Promise<boolean>;
  /** Ends the program and what it started. */
  close(): Promise<void>;
}

export type OpenHiddenTerminal = (o: {
  file: string;
  args: readonly string[];
  cwd: string;
  /** The whole environment, already built. */
  env: Record<string, string>;
  cols: number;
  rows: number;
}) => Promise<HiddenTerminal>;
