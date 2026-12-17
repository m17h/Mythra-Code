/** Readable model and effort names, times and durations for transcript turns. */

const EFFORT_LABELS: Record<string, string> = {
  none: "No reasoning", minimal: "Minimal", low: "Low", medium: "Medium", high: "High",
  xhigh: "Extra high", max: "Max", ultra: "Ultra",
};

export function effortLabel(effort: string | undefined): string | undefined {
  if (!effort || effort === "default") return undefined;
  return EFFORT_LABELS[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);
}

const titleCase = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * "claude-opus-4-7" → "Opus 4.7", "gpt-5.6-sol" → "GPT-5.6 Sol". The
 * provider is already named beside it, so its family prefix is dropped.
 * Anything else (OpenRouter slugs, local models) shows its last path part.
 */
export function modelLabel(model: string | undefined): string | undefined {
  const raw = model?.trim();
  if (!raw) return undefined;
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/.exec(raw);
  if (claude) return `${titleCase(claude[1])} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  const gpt = /^gpt-([\d.]+)(?:-([a-z]+))?(?:-([a-z]+))?$/.exec(raw);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${titleCase(gpt[2])}` : ""}${gpt[3] ? ` ${titleCase(gpt[3])}` : ""}`;
  const last = raw.split("/").at(-1) ?? raw;
  return last.length > 40 ? `${last.slice(0, 39)}…` : last;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "2:14 PM" today, "Yesterday 2:14 PM", "16 Dec" this year, "16 Dec 2025" before. */
export function turnTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  const clock = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (sameDay(date, today)) return clock;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(date, yesterday)) return `Yesterday ${clock}`;
  return date.toLocaleDateString(undefined, date.getFullYear() === today.getFullYear()
    ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** The full stamp for tooltips: "Tuesday 16 Dec, 2:14:08 PM". */
export function turnTimeFull(at: number): string {
  const date = new Date(at);
  return `${date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" })}, ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;
}

/** Short duration for run receipts: "22s", "1m 12s", "1h 4m". */
export function shortDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1_000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return total % 60 ? `${minutes}m ${total % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

/** A live clock: "0:42", "12:05", "1:02:09". */
export function clockDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const seconds = String(total % 60).padStart(2, "0");
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}:${seconds}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${seconds}`;
}
