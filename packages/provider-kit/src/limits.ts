// Plan limits a provider reports about its own subscription (Claude Max's 5-hour and weekly
// windows, ChatGPT's Codex quota). An adapter only passes on what the provider said; the engine
// keeps the last report per window and serves it on the `usage` topic (protocol ProviderLimit).

/** One window as the provider reported it. */
export interface LimitWindowReport {
  /** "5h", "weekly", "daily", "monthly", or a provider-scoped name such as "weekly Opus". */
  window: string;
  /**
   * 0-100. Null: the provider named the window without a share. In an `update`, absent means the
   * provider didn't say this time, so the last value stands.
   */
  usedPercent?: number | null;
  /** ISO time. In an `update`, absent means unchanged. */
  resetsAt?: string | null;
}

export interface LimitsReport {
  /**
   * `snapshot`: the whole set; a window it doesn't list is gone. `update`: only these windows
   * changed (a rolling push during a turn).
   */
  kind: "snapshot" | "update";
  windows: LimitWindowReport[];
  /**
   * The config folder of the sign-in that reported it (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), on a
   * push, so the engine can tell its accounts apart (M3.38). Absent: the user's own.
   */
  home?: string;
}

export type LimitsListener = (report: LimitsReport) => void;

/** A tiny fan-out for adapters: sessions and runtimes emit, the engine listens. */
export class LimitsEmitter {
  readonly #listeners = new Set<LimitsListener>();

  subscribe(listener: LimitsListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(report: LimitsReport): void {
    if (report.kind === "update" && report.windows.length === 0) return;
    for (const l of this.#listeners) {
      try {
        l(report);
      } catch {
        // A listener's failure never reaches the provider stream.
      }
    }
  }
}

const NAMED: Record<number, string> = { 300: "5h", 1440: "daily", 10080: "weekly" };

/** The protocol window name for a window length in minutes ("5h", "weekly", "90m"). */
export function windowName(minutes: number): string {
  const named = NAMED[minutes];
  if (named) return named;
  if (minutes >= 40_320 && minutes <= 44_640) return "monthly";
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** Epoch seconds as ISO, or null for anything that isn't a time: a reset is never worth a throw. */
export function resetTime(seconds: unknown): string | null {
  if (typeof seconds !== "number") return null;
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
