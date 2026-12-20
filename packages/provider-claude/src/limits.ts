// Claude's plan limits: the read (the SDK's structured `/usage` answer) and the push
// (`rate_limit_event` during a turn). Both only pass on what Claude said; nothing is estimated.
import type { LimitsReport, LimitWindowReport } from "@mythra/provider-kit";

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: number): number => Math.min(100, Math.max(0, v));

/** Claude's window keys, the same in the read and the push. Overage buckets are paid credit, not
 * a plan window, so they're left out. */
const WINDOWS: Record<string, string> = {
  five_hour: "5h",
  seven_day: "weekly",
  seven_day_opus: "weekly Opus",
  seven_day_sonnet: "weekly Sonnet",
};

function iso(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v * 1000).toISOString();
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * `usage_EXPERIMENTAL_…` answer → a snapshot. `utilization` here is 0-100. Null when plan limits
 * don't apply (API key, cloud providers, a login without the profile scope).
 * quirk: CLAUDE-048
 */
export function usageReport(answer: unknown): LimitsReport | null {
  const a = obj(answer);
  if (a.rate_limits_available !== true || !a.rate_limits) return null;
  const rl = obj(a.rate_limits);
  const windows: LimitWindowReport[] = [];
  const add = (window: string, w: Rec) => {
    if (windows.some((x) => x.window === window)) return;
    const used = num(w.utilization);
    windows.push({
      window,
      usedPercent: used === null ? null : pct(used),
      resetsAt: iso(w.resets_at),
    });
  };
  for (const [key, window] of Object.entries(WINDOWS)) {
    if (rl[key] && typeof rl[key] === "object") add(window, obj(rl[key]));
  }
  if (Array.isArray(rl.model_scoped)) {
    for (const m of rl.model_scoped.map(obj)) {
      if (typeof m.display_name === "string" && m.display_name) add(`weekly ${m.display_name}`, m);
    }
  }
  return { kind: "snapshot", windows };
}

/**
 * `rate_limit_event.rate_limit_info` → an update. Most events carry no utilization; when one does
 * it is 0-1, not a percentage. `rejected` means the window is used up. The CLI also sends an
 * undeclared `unifiedWindows` map with every window the event knows, in the same shape.
 * quirk: CLAUDE-045, CLAUDE-073
 */
export function rateLimitReport(info: unknown): LimitsReport | null {
  const i = obj(info);
  const windows: LimitWindowReport[] = [];
  const add = (type: unknown, w: Rec) => {
    const window = typeof type === "string" ? WINDOWS[type] : undefined;
    if (!window || windows.some((x) => x.window === window)) return;
    const r: LimitWindowReport = { window };
    const used = num(w.utilization);
    if (used !== null) r.usedPercent = pct(Math.round(used * 1000) / 10);
    else if (w.status === "rejected") r.usedPercent = 100;
    const resetsAt = iso(w.resetsAt);
    if (resetsAt) r.resetsAt = resetsAt;
    windows.push(r);
  };
  for (const [type, w] of Object.entries(obj(i.unifiedWindows))) add(type, obj(w));
  add(i.rateLimitType, i);
  return windows.length ? { kind: "update", windows } : null;
}
