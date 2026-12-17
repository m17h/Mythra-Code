import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight, Clock3, RefreshCw, RotateCcw } from "lucide-react";
import { getUsageRevision, OPENROUTER_ENDPOINT_RATE_NOTE, openRouterReportedCost, pricingRevision, subscribeUsage, type ModelPricing } from "../lib/usageLedger";
import {
  backgroundUsageRevision, backgroundUsageRows, openRouterReceiptRows, openRouterReceiptsKeptFrom, openRouterReceiptsRevision, subscribeBackgroundUsageRows, subscribeOpenRouterReceipts,
} from "../lib/usageBackground";
import { localDayKey, retainedUsageHistory, shiftDayKey, isDayKey } from "../lib/usageHistory";
import { onUsageIndexProgress, queryUsageIndex, rebuildUsageIndex, scanUsageIndex, usageIndexStatus, EMPTY_USAGE_INDEX_STATUS, type UsageIndexRow, type UsageIndexStatus } from "../lib/usageIndex";
import {
  clearUsagePriceOverride, setUsagePriceOverride, subscribeUsagePriceOverrides, usagePriceOverrides, usagePriceOverridesRevision, type UsagePriceOverride,
} from "../lib/usagePriceOverrides";
import {
  aggregateUsage, autoGrain, backgroundSourceRows, cacheHitRate, CHARGE_PAIRING_MARGIN_MS, finishUsageReport, historySourceRows, indexSourceRows, inputTokens, MAX_CHART_PERIODS,
  modelDisplayName, periodCount, periodGrid, priceRows, pricedSpan, providerLabel, providerSlot, resolveRate, tierLabel, withOpenRouterCharges,
  type ReportGroup, type ReportModel, type ResolvedRate, type UsageAmounts, type UsageReport, type UsageReportGrain,
} from "../lib/usageReport";
import { usageResetText, usageWindowPace, type UsagePageLimit } from "../lib/providerUsage";
import { isTauri } from "@tauri-apps/api/core";
import { AppActionMenu } from "./AppActionMenu";
import { AppSelectMenu } from "./AppSelectMenu";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { PricingStatus } from "./UsageDashboard";
import { UsagePaceNote, UsagePaceTrack } from "./UsagePace";
import { UsageStackedChart, type StackedSeries } from "./UsageStackedChart";
import { SpendingLimits } from "./SpendingLimits";
import { previewUsagePageSource, type UsagePageSource } from "./usageDashboardPreview";
import "./UsagePage.css";

// ---------------------------------------------------------------------------
// Formatting

const COMPACT = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const whole = (value: number) => Math.round(value).toLocaleString();
const compact = (value: number) => (Math.abs(value) < 10_000 ? whole(value) : COMPACT.format(Math.round(value)));
function usd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0.00";
  if (value < 0.01) return "<$0.01";
  if (value >= 10_000) return `$${Math.round(value).toLocaleString()}`;
  return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
/** Axis labels: short money. */
function usdShort(value: number): string {
  if (value <= 0) return "$0";
  if (value >= 1_000) return `$${COMPACT.format(value)}`;
  if (value >= 10) return `$${Math.round(value)}`;
  if (value >= 1) return `$${value.toFixed(1)}`;
  return `$${value.toFixed(2)}`;
}
function share(part: number, total: number): string {
  const value = total > 0 ? part / total * 100 : 0;
  return value > 0 && value < 1 ? "<1%" : `${Math.round(value)}%`;
}
function rateText(value: number | undefined): string {
  if (value === undefined) return "—";
  const cents = value * 100;
  return `$${value.toFixed(Math.abs(cents - Math.round(cents)) < 1e-9 ? 2 : value < 0.001 ? 4 : 3)}`;
}
function when(at: number, now: number): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return localDayKey(date) === localDayKey(now) ? `today ${time}` : `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

// ---------------------------------------------------------------------------
// Range

type Preset = "today" | "7d" | "30d" | "90d" | "month" | "all" | "custom";
const PRESETS: Array<{ id: Preset; label: string }> = [
  { id: "today", label: "Today" }, { id: "7d", label: "7 days" }, { id: "30d", label: "30 days" }, { id: "90d", label: "90 days" },
  { id: "month", label: "This month" }, { id: "all", label: "All time" }, { id: "custom", label: "Custom" },
];
const GRAINS: Array<{ id: UsageReportGrain; label: string }> = [
  { id: "hour", label: "Hour" }, { id: "day", label: "Day" }, { id: "week", label: "Week" }, { id: "month", label: "Month" },
];

function dayStart(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date).getTime();
}

/** [fromMs, toMs) in local days; null is open-ended. */
function rangeFor(preset: Preset, today: string, custom: { from: string; to: string }): { fromMs: number | null; toMs: number | null } {
  const back = (days: number) => ({ fromMs: dayStart(shiftDayKey(today, -days)), toMs: null });
  if (preset === "today") return back(0);
  if (preset === "7d") return back(6);
  if (preset === "30d") return back(29);
  if (preset === "90d") return back(89);
  if (preset === "month") return { fromMs: dayStart(`${today.slice(0, 8)}01`), toMs: null };
  if (preset === "all") return { fromMs: null, toMs: null };
  let from = isDayKey(custom.from) ? custom.from : today;
  let to = isDayKey(custom.to) ? custom.to : today;
  if (from > to) [from, to] = [to, from];
  return { fromMs: dayStart(from), toMs: to >= today ? null : dayStart(shiftDayKey(to, 1)) };
}

function periodLabels(start: number, grain: UsageReportGrain): { short: string; long: string } {
  const date = new Date(start);
  if (grain === "hour") {
    // When clocks fall back an hour repeats; name the zone so the two read apart.
    const repeated = [start - 3_600_000, start + 3_600_000].some((other) => new Date(other).getHours() === date.getHours());
    const hour = date.toLocaleTimeString([], { hour: "numeric", ...(repeated ? { timeZoneName: "short" } : {}) });
    return { short: hour, long: `${date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}, ${hour}` };
  }
  if (grain === "day") return { short: date.toLocaleDateString(undefined, { month: "short", day: "numeric" }), long: date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) };
  if (grain === "week") return { short: date.toLocaleDateString(undefined, { month: "short", day: "numeric" }), long: `Week of ${date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` };
  return { short: date.toLocaleDateString(undefined, { month: "short", year: "2-digit" }), long: date.toLocaleDateString(undefined, { month: "long", year: "numeric" }) };
}

function rangeTitle(fromMs: number, toMs: number): string {
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };
  const first = new Date(fromMs).toLocaleDateString(undefined, options);
  const last = new Date(toMs - 1).toLocaleDateString(undefined, options);
  return first === last ? first : `${first} – ${last}`;
}

// ---------------------------------------------------------------------------
// Data

const LIVE_SOURCE: UsagePageSource = {
  scan: scanUsageIndex, status: usageIndexStatus, query: queryUsageIndex, rebuild: rebuildUsageIndex,
  onProgress: onUsageIndexProgress, history: () => retainedUsageHistory().buckets, background: backgroundUsageRows,
  receipts: openRouterReceiptRows, receiptsKeptFrom: openRouterReceiptsKeptFrom, reported: openRouterReportedCost,
};

/** Development only: `VITE_PREVIEW_USAGE_DASHBOARD=1` shows synthetic usage. */
const PREVIEW_ENABLED = import.meta.env.DEV && Boolean(import.meta.env.VITE_PREVIEW_USAGE_DASHBOARD?.trim());

function useMinuteClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  return now;
}

/** Index status and rows for one range. Starts an incremental scan on open,
 * follows its progress, and refetches as records land (at most every 4s).
 * Rows are tied to the bounds they were queried for: a refresh of the same
 * range keeps showing the last rows, but a new range never shows another
 * range's rows, and a failed query for it is reported rather than hidden. */
function useUsageIndex(source: UsagePageSource, fromMs: number | null, toMs: number | null) {
  const [status, setStatus] = useState<UsageIndexStatus>(EMPTY_USAGE_INDEX_STATUS);
  const [result, setResult] = useState<{ bounds: string; rows: UsageIndexRow[] } | null>(null);
  const [queryError, setQueryError] = useState<{ bounds: string; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dataRevision, setDataRevision] = useState(0);
  const lastRefetch = useRef(0);
  const pendingRefetch = useRef<number | undefined>(undefined);

  const bump = useCallback((immediate: boolean) => {
    window.clearTimeout(pendingRefetch.current);
    const wait = immediate ? 0 : Math.max(0, 4_000 - (Date.now() - lastRefetch.current));
    pendingRefetch.current = window.setTimeout(() => { lastRefetch.current = Date.now(); setDataRevision((value) => value + 1); }, wait);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void source.onProgress((progress) => {
      if (disposed) return;
      setStatus((current) => ({ ...current, state: progress.state, filesDone: progress.filesDone, filesTotal: progress.filesTotal, ...(progress.error ? { error: progress.error } : {}) }));
      if (progress.state !== "scanning") {
        void source.status().then((next) => { if (!disposed) setStatus(next); }, () => undefined);
        bump(true);
      } else if (progress.recordsAdded > 0) bump(false);
    }).then((stop) => { if (disposed) stop(); else unlisten = stop; });
    void source.scan().then((next) => { if (!disposed) setStatus(next); }, (reason) => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; unlisten?.(); window.clearTimeout(pendingRefetch.current); };
  }, [source, bump]);

  const bounds = `${fromMs ?? ""}|${toMs ?? ""}`;
  useEffect(() => {
    let disposed = false;
    source.query(fromMs, toMs).then(
      (next) => { if (!disposed) { setResult({ bounds, rows: next }); setQueryError(null); } },
      (reason) => { if (!disposed) setQueryError({ bounds, message: String(reason) }); },
    );
    return () => { disposed = true; };
  }, [source, fromMs, toMs, bounds, dataRevision]);

  const rebuild = useCallback(async () => {
    try { setStatus(await source.rebuild()); setResult(null); bump(true); } catch (reason) { setError(String(reason)); }
  }, [source, bump]);
  const rescan = useCallback(async () => {
    try { setStatus(await source.scan()); } catch (reason) { setError(String(reason)); }
  }, [source]);
  const retry = useCallback(() => { setQueryError(null); bump(true); }, [bump]);
  const rows = result?.bounds === bounds ? result.rows : null;
  const failure = queryError?.bounds === bounds ? queryError.message : null;
  return { status, rows, error: failure ?? error, queryFailed: Boolean(failure) && rows === null, rebuild, rescan, retry };
}

// ---------------------------------------------------------------------------
// Small parts

function Segmented<T extends string>({ label, options, value, onChange, disabled }: {
  label: string; options: Array<{ id: T; label: string }>; value: T; onChange: (value: T) => void; disabled?: (id: T) => string | undefined;
}) {
  const group = useRef<HTMLDivElement>(null);
  const enabled = options.filter((item) => !disabled?.(item.id));
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = enabled.findIndex((item) => item.id === value);
    const next = event.key === "ArrowRight" || event.key === "ArrowDown" ? (index + 1) % enabled.length
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (index - 1 + enabled.length) % enabled.length
        : event.key === "Home" ? 0 : event.key === "End" ? enabled.length - 1 : -1;
    if (next < 0 || !enabled.length) return;
    event.preventDefault();
    onChange(enabled[next].id);
    const target = options.indexOf(enabled[next]);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[target]?.focus();
  };
  return <div ref={group} className="usage-page-segmented" role="radiogroup" aria-label={label}>
    {options.map((item) => {
      const reason = disabled?.(item.id);
      return <button key={item.id} type="button" role="radio" aria-checked={value === item.id} tabIndex={value === item.id ? 0 : -1}
        className={value === item.id ? "selected" : ""} disabled={Boolean(reason)} title={reason} onClick={() => onChange(item.id)} onKeyDown={keyDown}>{item.label}</button>;
    })}
  </div>;
}

function Stat({ label, value, detail, badge }: { label: string; value: string; detail: ReactNode; badge?: string }) {
  return <div className="usage-page-stat">
    <span className="usage-page-stat-label">{label}{badge && <em>{badge}</em>}</span>
    <strong>{value}</strong>
    <small>{detail}</small>
  </div>;
}

function Card({ title, note, actions, children, className = "", id }: { title: string; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  const headingId = useId();
  return <section className={`usage-page-card ${className}`} aria-labelledby={headingId} id={id}>
    <header className="usage-page-card-head">
      <div><h3 id={headingId}>{title}</h3>{note && <p>{note}</p>}</div>
      {actions && <div className="usage-page-card-actions">{actions}</div>}
    </header>
    {children}
  </section>;
}

function TableToggle({ children }: { children: ReactNode }) {
  return <details className="usage-page-table-toggle">
    <summary><ChevronRight size={14} aria-hidden="true" className="usage-page-disclosure" />Show as table</summary>
    <div className="usage-page-table-scroll">{children}</div>
  </details>;
}

/** Labelled share bars: one row per part, value right, share of the total under it. */
function ShareList({ rows, total, format, caption }: {
  rows: Array<{ id: string; label: string; value: number; slot: number; detail?: string; display?: string }>; total: number; format: (value: number) => string; caption: string;
}) {
  if (!rows.some((row) => row.value > 0 || row.display)) return <p className="usage-page-none">Nothing in this range.</p>;
  return <ul className="usage-page-share-list" aria-label={caption}>
    {rows.map((row) => <li key={row.id}>
      <span className="usage-page-share-head"><span><span className={`usage-swatch slot-${row.slot}`} aria-hidden="true" />{row.label}</span><b>{row.display ?? format(row.value)}</b></span>
      <span className="usage-page-share-bar" aria-hidden="true"><span className={`slot-${row.slot}`} style={{ width: `${total > 0 ? Math.max(row.value > 0 ? 0.5 : 0, row.value / total * 100) : 0}%` }} /></span>
      <small>{share(row.value, total)}{row.detail ? ` · ${row.detail}` : ""}</small>
    </li>)}
  </ul>;
}

// ---------------------------------------------------------------------------
// Sections

function ScanStatus({ status, error, now, onRescan, onRebuild, preview }: {
  status: UsageIndexStatus; error: string | null; now: number; onRescan: () => void; onRebuild: () => void; preview: boolean;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  // A disclosure panel that floats: close it on an outside click or Escape.
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (details.current?.open && !details.current.contains(event.target as Node)) details.current.open = false; };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || !details.current?.open) return;
      event.preventDefault();
      details.current.open = false;
      details.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape, true); };
  }, []);
  const scanning = status.state === "scanning";
  const failed = status.state === "error" || Boolean(error);
  const text = scanning
    ? `Scanning ${whole(status.filesDone)}${status.filesTotal ? ` / ${whole(status.filesTotal)}` : ""} files…`
    : failed ? "Couldn’t finish reading transcripts"
      : status.lastScanAt ? `Scanned ${when(status.lastScanAt, now)}` : "Not scanned yet";
  return <div className="usage-page-scan">
    <details ref={details} className="usage-page-scan-details">
      <summary className={failed ? "warn" : scanning ? "busy" : "ok"}>
        {scanning ? <PixelWorkingMark /> : <span className="usage-page-dot" aria-hidden="true" />}
        <span role="status">{text}</span>
        <ChevronRight size={14} aria-hidden="true" className="usage-page-disclosure" />
      </summary>
      <div className="usage-page-popover-panel">
        <p>Mythra reads Claude Code transcripts and Codex session logs on this device, counts each API response once, and keeps the totals even after those apps delete old transcripts.</p>
        {(error || status.error) && <p className="usage-page-warn">{status.error ?? error}</p>}
        <ul className="usage-page-sources">
          {status.sources.map((item) => <li key={`${item.id}:${item.path}`}>
            <strong>{item.id === "claude" ? "Claude Code" : item.id === "codex" ? "Codex" : item.id === "mythra-codex" ? "Mythra (Codex)" : item.id}</strong>
            <span>{item.present ? `${whole(item.files)} files` : "Not found"}</span>
            <code>{item.path}</code>
          </li>)}
          {!status.sources.length && <li><span>{isTauri() || preview ? "No sources reported yet." : "Reading transcripts needs the desktop app."}</span></li>}
        </ul>
        <p>{whole(status.records)} API responses indexed{status.skippedFiles ? ` · ${whole(status.skippedFiles)} files couldn’t be read and were skipped` : ""}.</p>
      </div>
    </details>
    <AppActionMenu compact label="Usage index" ariaLabel="Usage index actions" triggerTitle="Usage index actions" disabled={scanning} items={[
      { id: "rescan", label: "Rescan now", description: "Read new transcript lines now", icon: <RefreshCw size={14} aria-hidden="true" />, onSelect: onRescan },
      { id: "rebuild", label: "Rebuild index", description: "Forget the index and read every transcript again", icon: <RotateCcw size={14} aria-hidden="true" />, onSelect: onRebuild },
    ]} />
  </div>;
}

function LimitsSection({ limits, now, reported, onRetryCredits }: {
  limits: UsagePageLimit[]; now: number; reported: { cost: number; requests: number }; onRetryCredits?: () => void;
}) {
  if (!limits.length) return null;
  return <section className="usage-page-limits" aria-label="Plan limits and balances">
    {limits.map(({ provider, view }) => <div key={provider} className="usage-page-card usage-page-limit-card">
      <header className="usage-page-card-head">
        <div><h3>{provider === "claude" ? "Claude Code" : provider === "openrouter" ? "OpenRouter" : "OpenAI Codex"}</h3><p>{view.planLabel ?? view.label}</p></div>
        {view.updatedAt && <span className="usage-page-limit-age"><Clock3 size={12} aria-hidden="true" />{when(view.updatedAt, now)}</span>}
      </header>
      {provider === "openrouter" ? <div className="usage-page-balance">
        <strong>{view.summary}</strong>
        {view.retryable && onRetryCredits && <button type="button" className="secondary-button usage-page-small-button" onClick={onRetryCredits}>
          <RefreshCw size={14} aria-hidden="true" />Try again
        </button>}
        <small>{reported.requests
          ? `OpenRouter has reported ${usd(reported.cost)} in charges for ${whole(reported.requests)} ${reported.requests === 1 ? "request" : "requests"} Mythra sent, all time.`
          : "No OpenRouter charges reported to Mythra yet."}</small>
      </div> : view.windows?.length ? <ul className="usage-page-limit-list">
        {view.windows.map((window, index) => {
          const pace = usageWindowPace(window, now);
          return <li key={`${window.label}-${index}`}>
            <span className="usage-page-limit-head"><strong>{window.label}</strong><b>{window.percentLabel}</b></span>
            <UsagePaceTrack label={window.label} percent={window.percent} percentLabel={window.percentLabel} pace={pace} />
            <span className="usage-page-limit-foot"><small>{usageResetText(window, now)}</small><UsagePaceNote pace={pace} /></span>
          </li>;
        })}
      </ul> : <p className="usage-page-none">{view.summary}</p>}
    </div>)}
  </section>;
}

/** How a borrowed rate stands in, for labels: "priced as …". */
function matchedText(rate: ResolvedRate): string {
  if (!rate.matchedModel) return "";
  const name = modelDisplayName(rate.matchedModel);
  if (rate.fallback === "variant-base") return `${name} on OpenRouter (estimate)`;
  if (rate.fallback === "first-party") return `${name} at ${rate.pricing?.source ?? "the vendor"}’s direct rate (estimate)`;
  return name;
}

function rateOrigin(rate: ResolvedRate): string {
  if (rate.kind === "custom") return "Custom price";
  if (rate.kind === "local") return "Local model · no API cost";
  if (rate.kind === "free") return "Free variant · no charge";
  if (rate.kind === "none" || !rate.pricing) return rate.reason ?? "No published rate";
  const pricing: ModelPricing = rate.pricing;
  const origin = pricing.source === "OpenRouter" ? pricing.note === OPENROUTER_ENDPOINT_RATE_NOTE ? "OpenRouter endpoint rate" : "OpenRouter model list"
    : pricing.origin === "official" ? `${pricing.source} pricing page` : pricing.origin === "catalog" ? "Mythra catalog" : "Bundled rate";
  const matched = rate.matchedModel ? `Priced as ${matchedText(rate)} · ` : "";
  return `${matched}${origin}${pricing.asOf && /^\d{4}-/.test(pricing.asOf) ? `, ${pricing.asOf}` : ""}`;
}

/** Cost cell: OpenRouter's charge where it reported one, else the estimate. */
function costCell(amounts: UsageAmounts, strong = false): ReactNode {
  if (!amounts.pricedTokens && !amounts.billedRequests) return <span className="usage-page-muted">Unpriced</span>;
  const value = strong ? <strong>{usd(amounts.cost)}</strong> : usd(amounts.cost);
  if (!amounts.billedRequests) return value;
  return <>{value}<small>{amounts.approximateCost > 0 ? `approximate · incl. ${usd(amounts.billedCost)} billed`
    : amounts.billedCost >= amounts.cost - 1e-9 ? "billed by OpenRouter" : `incl. ${usd(amounts.billedCost)} billed`}</small></>;
}

function ModelsTable({ models, totalCost }: { models: ReportModel[]; totalCost: number }) {
  if (!models.length) return <p className="usage-page-none">No model usage in this range.</p>;
  return <div className="usage-page-table-scroll"><table className="usage-page-table usage-page-models">
    <caption className="sr-only">Tokens and estimated cost by model</caption>
    <thead><tr>
      <th scope="col">Model</th><th scope="col" className="usage-page-optional">Input</th><th scope="col" className="usage-page-optional">Cache read</th>
      <th scope="col" className="usage-page-optional">Cache write</th><th scope="col" className="usage-page-optional">Output</th>
      <th scope="col">Tokens</th><th scope="col">Est. cost</th><th scope="col" className="usage-page-share-col">Share</th>
    </tr></thead>
    <tbody>{models.map((model) => {
      const { amounts, rate } = model;
      return <tr key={rate.key}>
        <th scope="row">
          <span className="usage-page-model-name">
            <span className={`usage-swatch slot-${providerSlot(model.provider)}`} aria-hidden="true" />
            <span>{modelDisplayName(model.model)}{model.tier !== "standard" && <em className="usage-page-tag">{tierLabel(model.tier)}</em>}
              {rate.kind === "custom" && <em className="usage-page-tag">Custom</em>}</span>
          </span>
          <small>{providerLabel(model.provider)} · {whole(amounts.requests)} requests{rate.kind === "matched" && rate.matchedModel ? ` · priced as ${matchedText(rate)}` : ""}{rate.kind === "free" ? " · free variant" : ""}</small>
        </th>
        <td className="usage-page-optional">{compact(amounts.uncachedInput)}</td>
        <td className="usage-page-optional">{compact(amounts.cacheRead)}</td>
        <td className="usage-page-optional">{compact(amounts.cacheWrite)}</td>
        <td className="usage-page-optional">{compact(amounts.output)}</td>
        <td><strong>{compact(amounts.total)}</strong></td>
        <td>{costCell(amounts, true)}</td>
        <td className="usage-page-share-col"><span className="usage-page-share-cell"><span className="usage-page-share-bar" aria-hidden="true"><span className={`slot-${providerSlot(model.provider)}`} style={{ width: `${totalCost > 0 ? amounts.cost / totalCost * 100 : 0}%` }} /></span><small>{share(amounts.cost, totalCost)}</small></span></td>
      </tr>;
    })}</tbody>
  </table></div>;
}

function GroupTable({ groups, total, firstColumn, slotOf }: { groups: ReportGroup[]; total: UsageAmounts; firstColumn: string; slotOf?: (id: string) => number }) {
  if (!groups.length) return <p className="usage-page-none">Nothing in this range.</p>;
  return <div className="usage-page-table-scroll"><table className="usage-page-table">
    <caption className="sr-only">{`Requests, tokens and estimated cost by ${firstColumn.toLowerCase()}`}</caption>
    <thead><tr><th scope="col">{firstColumn}</th><th scope="col">Requests</th><th scope="col">Tokens</th><th scope="col">Est. cost</th><th scope="col" className="usage-page-share-col">Share</th></tr></thead>
    <tbody>{groups.map((item, index) => {
      const slot = slotOf?.(item.id) ?? Math.min(6, index + 1);
      return <tr key={item.id}>
        <th scope="row"><span className="usage-page-model-name"><span className={`usage-swatch slot-${slot}`} aria-hidden="true" /><span>{item.label}</span></span></th>
        <td>{compact(item.amounts.requests)}</td>
        <td>{compact(item.amounts.total)}</td>
        <td>{costCell(item.amounts)}</td>
        <td className="usage-page-share-col"><span className="usage-page-share-cell"><span className="usage-page-share-bar" aria-hidden="true"><span className={`slot-${slot}`} style={{ width: `${total.cost > 0 ? item.amounts.cost / total.cost * 100 : 0}%` }} /></span><small>{share(item.amounts.cost, total.cost)}</small></span></td>
      </tr>;
    })}</tbody>
  </table></div>;
}

type PriceDraft = Record<"input" | "cacheRead" | "cacheWrite" | "output", string>;
const PRICE_FIELDS: Array<{ id: keyof PriceDraft; label: string; optional?: boolean }> = [
  { id: "input", label: "Input" }, { id: "cacheRead", label: "Cache read", optional: true },
  { id: "cacheWrite", label: "Cache write", optional: true }, { id: "output", label: "Output" },
];

function draftFrom(pricing: ModelPricing | undefined): PriceDraft {
  const text = (value: number | undefined) => (value === undefined ? "" : String(value));
  return { input: text(pricing?.inputPerMillion), cacheRead: text(pricing?.cachedInputPerMillion), cacheWrite: text(pricing?.cacheWriteInputPerMillion), output: text(pricing?.outputPerMillion) };
}

function PriceEditorRow({ entry, editing, onEdit, onDone }: {
  entry: { key: string; provider: string; model: string; tier: string; rate: ResolvedRate };
  editing: boolean; onEdit: () => void; onDone: () => void;
}) {
  const [draft, setDraft] = useState<PriceDraft>(() => draftFrom(entry.rate.pricing));
  const [problem, setProblem] = useState("");
  const firstField = useRef<HTMLInputElement>(null);
  const pricingRef = useRef(entry.rate.pricing);
  pricingRef.current = entry.rate.pricing;
  useEffect(() => {
    if (!editing) return;
    setDraft(draftFrom(pricingRef.current));
    setProblem("");
    requestAnimationFrame(() => firstField.current?.focus());
  }, [editing]);
  const label = `${modelDisplayName(entry.model)}${entry.tier !== "standard" ? ` (${tierLabel(entry.tier)})` : ""}`;
  const save = () => {
    const parse = (value: string) => (value.trim() === "" ? undefined : Number(value));
    const values = { input: parse(draft.input), cacheRead: parse(draft.cacheRead), cacheWrite: parse(draft.cacheWrite), output: parse(draft.output) };
    if (values.input === undefined || values.output === undefined) { setProblem("Input and output prices are required."); return; }
    if (Object.values(values).some((value) => value !== undefined && (!Number.isFinite(value) || value < 0))) { setProblem("Use non-negative numbers for prices."); return; }
    const price: UsagePriceOverride = { input: values.input, output: values.output,
      ...(values.cacheRead !== undefined ? { cacheRead: values.cacheRead } : {}), ...(values.cacheWrite !== undefined ? { cacheWrite: values.cacheWrite } : {}) };
    setUsagePriceOverride(entry, price);
    onDone();
  };
  const pricing = entry.rate.pricing;
  return <tr className={editing ? "editing" : undefined} data-price-key={entry.key}>
    <th scope="row">
      <span className="usage-page-model-name"><span className={`usage-swatch slot-${providerSlot(entry.provider)}`} aria-hidden="true" /><span>{label}</span></span>
      <small>{providerLabel(entry.provider)} · {rateOrigin(entry.rate)}</small>
    </th>
    {PRICE_FIELDS.map((field) => <td key={field.id}>
      {editing
        ? <input ref={field.id === "input" ? firstField : undefined} type="number" min={0} step="0.01" inputMode="decimal" value={draft[field.id]}
            placeholder={field.optional ? "= input" : "Required"} aria-label={`${field.label} price for ${label}, USD per 1M tokens`}
            onChange={(event) => setDraft({ ...draft, [field.id]: event.target.value })}
            onKeyDown={(event) => { if (event.key === "Enter") save(); if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onDone(); } }} />
        : pricing ? rateText(field.id === "input" ? pricing.inputPerMillion : field.id === "output" ? pricing.outputPerMillion
          : field.id === "cacheRead" ? pricing.cachedInputPerMillion ?? pricing.inputPerMillion : pricing.cacheWriteInputPerMillion ?? pricing.inputPerMillion)
          : <span className="usage-page-muted">—</span>}
    </td>)}
    <td><div className="usage-page-price-actions">
      {editing ? <>
        {problem && <span className="usage-page-warn" role="alert">{problem}</span>}
        <button type="button" className="primary-button usage-page-small-button" onClick={save}>Save</button>
        <button type="button" className="secondary-button usage-page-small-button" onClick={onDone}>Cancel</button>
      </> : <>
        <button type="button" className="secondary-button usage-page-small-button" onClick={onEdit} aria-label={`Set a custom price for ${label}`}>{entry.rate.kind === "none" ? "Set price" : "Edit"}</button>
        {entry.rate.kind === "custom" && <button type="button" className="secondary-button usage-page-small-button" onClick={() => clearUsagePriceOverride(entry.key)} aria-label={`Reset price for ${label} to automatic`}>Reset to automatic</button>}
      </>}
    </div></td>
  </tr>;
}

function PricesEditor({ models, editing, onEdit }: { models: ReportModel[]; editing: string | null; onEdit: (key: string | null) => void }) {
  const overrides = usagePriceOverrides();
  const entries = models.map((model) => ({ key: model.rate.key, provider: model.provider, model: model.model, tier: model.tier, rate: model.rate }));
  const listed = new Set(entries.map((entry) => entry.key));
  // Custom prices for models outside this range stay listed so they can be reset.
  for (const [key, { provider, model, tier }] of overrides) {
    if (listed.has(key)) continue;
    entries.push({ key, provider, model, tier, rate: resolveRate(provider, model, tier, overrides) });
  }
  if (!entries.length) return <p className="usage-page-none">Prices appear here for every model with usage in this range.</p>;
  return <div className="usage-page-table-scroll"><table className="usage-page-table usage-page-prices">
    <caption className="sr-only">Model prices in USD per 1M tokens</caption>
    <thead><tr><th scope="col">Model</th>{PRICE_FIELDS.map((field) => <th key={field.id} scope="col">{field.label}</th>)}<th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
    <tbody>{entries.map((entry) => <PriceEditorRow key={entry.key} entry={entry} editing={editing === entry.key}
      onEdit={() => onEdit(entry.key)} onDone={() => onEdit(null)} />)}</tbody>
  </table></div>;
}

const TOKEN_PARTS = [
  { id: "uncachedInput", label: "Uncached input", slot: 1, cost: "inputCost" },
  { id: "cacheRead", label: "Cache read", slot: 2, cost: "cacheReadCost" },
  { id: "cacheWrite", label: "Cache write", slot: 3, cost: "cacheWriteCost" },
  { id: "output", label: "Output", slot: 4, cost: "outputCost" },
] as const;

const TIER_SLOTS: Record<string, number> = { standard: 1, fast: 2, flex: 3, batch: 4 };

/** How this page prices usage; replaces the dashboard's ledger-based notes,
 * which describe rates frozen at recording time. */
const PRICING_EXPLANATION = <>
  <p>Costs on this page are API-equivalent estimates, not your bill, except where OpenRouter reported its charge. Each model is priced at its latest known rate — from the provider’s pricing page, the Mythra catalog, the rates bundled with this build, or OpenRouter’s model list (the last rates read are saved, so they still apply offline) — and that one rate is applied to every date in the range, including usage from before the rate took effect.</p>
  <h6>How rates are chosen</h6>
  <ul className="usage-pricing-notes">
    <li>A custom price you set replaces the automatic rate for that model and service tier on every date. Reset to automatic removes it.</li>
    <li>A model with no rate of its own can be priced at the rate of the model its id names, such as OpenRouter’s <code>anthropic/claude-…</code> at Anthropic’s direct rate. Those models are marked “priced as …”. OpenRouter’s <code>:free</code> variants cost nothing. Other variants, like <code>:nitro</code> or <code>:online</code>, use their own rate when OpenRouter lists one, otherwise OpenRouter’s rate for the base model, as an estimate: they can cost more (<code>:online</code> adds web search).</li>
    <li>Each service tier needs its own published rate. A tier without one stays unpriced rather than being estimated with a multiplier.</li>
    <li>Where a provider lists no separate cache rate, cache reads and writes are priced as input. Claude’s 1-hour cache writes use the 1-hour rate (twice input when none is listed).</li>
    <li>Cursor Auto isn’t priced because Cursor doesn’t report which model served it. LM Studio runs locally and costs nothing.</li>
    <li>When OpenRouter reports what a response cost, that charge replaces the estimate. Mythra records these for its own OpenRouter chats and background helpers, from when it began dating them. Charges without a matching logged request still count, as cost only. OpenRouter use in other apps, and earlier Mythra requests, are estimated from tokens. OpenRouter’s activity page has your actual bill.</li>
    <li>Codex logs record cache writes as zero when OpenRouter doesn’t report them, so a cache write by a Claude model through OpenRouter can be estimated at the input rate. OpenRouter’s reported charge, where there is one, is unaffected.</li>
  </ul>
</>;

// ---------------------------------------------------------------------------
// Page

/** The closest ancestor that scrolls vertically (the Settings pane). */
function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

export type UsagePageTab = "spending" | "limits" | "prices";

/** Settings → Usage: Spending (everything this device has used), Limits and Prices. */
export interface UsagePageProps {
  /** Which tab Settings shows; the page stays mounted across tabs so its range and filters persist. */
  tab: UsagePageTab;
  /** Moves Settings to another tab ("Set price" on unpriced usage opens Prices). */
  onTab?: (tab: UsagePageTab) => void;
  limits: UsagePageLimit[];
  onRefreshLimits?: () => void;
  /** Reads the OpenRouter balance again now, after a failed read. */
  onRetryOpenRouterCredits?: () => void;
  onRefreshPricing?: () => Promise<void>;
  openRouterPricingError?: string;
}

export function UsagePage({ tab, onTab, limits: liveLimits, onRefreshLimits, onRetryOpenRouterCredits, onRefreshPricing, openRouterPricingError }: UsagePageProps) {
  const [source] = useState<UsagePageSource>(() => (PREVIEW_ENABLED ? previewUsagePageSource() : LIVE_SOURCE));
  const preview = Boolean(source.preview);
  const now = useMinuteClock();
  const today = localDayKey(now);
  const [preset, setPreset] = useState<Preset>("30d");
  const [custom, setCustom] = useState(() => ({ from: shiftDayKey(localDayKey(), -6), to: localDayKey() }));
  const [chosenGrain, setGrain] = useState<UsageReportGrain | null>(null);
  const [providerFilter, setProviderFilter] = useState<string | null>(null);
  const [clientFilter, setClientFilter] = useState<string | null>(null);
  const [editingPrice, setEditingPrice] = useState<string | null>(null);
  const range = useMemo(() => rangeFor(preset, today, custom), [preset, today, custom]);
  // Read a little past the range so OpenRouter charges near its edges pair
  // with the same requests whatever the range; rows outside it are dropped.
  const { status, rows, error, queryFailed, rebuild, rescan, retry } = useUsageIndex(source,
    range.fromMs === null ? null : range.fromMs - CHARGE_PAIRING_MARGIN_MS, range.toMs === null ? null : range.toMs + CHARGE_PAIRING_MARGIN_MS);

  // Read both subscriptions' limits on open; App keeps polling them while shown.
  useEffect(() => { onRefreshLimits?.(); }, [onRefreshLimits]);

  // Three independent revisions, so each kind of change redoes only its part:
  // rates (any pricing source) and custom prices reprice everything; chat
  // usage only touches the small history and background sets, never the index.
  const ratesRevision = useSyncExternalStore(subscribeUsage, pricingRevision, pricingRevision);
  const usageRevision = useSyncExternalStore(subscribeUsage, getUsageRevision, getUsageRevision);
  const backgroundRevision = useSyncExternalStore(subscribeBackgroundUsageRows, backgroundUsageRevision, backgroundUsageRevision);
  const overridesRevision = useSyncExternalStore(subscribeUsagePriceOverrides, usagePriceOverridesRevision, usagePriceOverridesRevision);
  const receiptsRevision = useSyncExternalStore(subscribeOpenRouterReceipts, openRouterReceiptsRevision, openRouterReceiptsRevision);
  // OpenRouter's relay charges replace estimates for the Mythra index rows
  // they pair with; helper charges are already on their own helper rows.
  const pricedIndex = useMemo(() => {
    const overrides = usagePriceOverrides();
    return priceRows(withOpenRouterCharges(indexSourceRows(rows ?? []), source.receipts(), {
      fromMs: range.fromMs, toMs: range.toMs, keptFrom: source.receiptsKeptFrom(),
      pricingOf: (row) => resolveRate(row.provider, row.model, row.tier, overrides).pricing,
    }), overrides);
  },
  // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, rows, range.fromMs, range.toMs, ratesRevision, overridesRevision, receiptsRevision]);
  const pricedExtra = useMemo(() => priceRows([
    ...historySourceRows(source.history(), range.fromMs, range.toMs),
    ...backgroundSourceRows(source.background(), range.fromMs, range.toMs),
  ], usagePriceOverrides()),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [source, range.fromMs, range.toMs, usageRevision, backgroundRevision, ratesRevision, overridesRevision]);
  // All-time OpenRouter charges, dated or not, for the balance card.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reported = useMemo(() => source.reported(), [source, usageRevision, receiptsRevision]);
  const span = useMemo(() => pricedSpan([pricedIndex, pricedExtra]), [pricedIndex, pricedExtra]);

  const chartFrom = range.fromMs ?? span.earliest ?? dayStart(shiftDayKey(today, -29));
  const chartTo = range.toMs ?? Math.max(now, (span.latest ?? now) + 1);
  const grainReason = useCallback((grain: UsageReportGrain) => (
    periodCount(chartFrom, chartTo, grain, MAX_CHART_PERIODS) > MAX_CHART_PERIODS ? "Too many columns for this range" : undefined
  ), [chartFrom, chartTo]);
  const automaticGrain = useMemo(() => {
    let grain = autoGrain(chartFrom, chartTo);
    const order: UsageReportGrain[] = ["hour", "day", "week", "month"];
    while (grainReason(grain) && grain !== "month") grain = order[order.indexOf(grain) + 1];
    return grain;
  }, [chartFrom, chartTo, grainReason]);
  const grain = chosenGrain && !grainReason(chosenGrain) ? chosenGrain : automaticGrain;

  const filters = useMemo(() => ({ provider: providerFilter, client: clientFilter }), [providerFilter, clientFilter]);
  // Key aggregation to the period grid, not the minute clock: All time's end
  // moves every minute but its columns change only when a new period starts.
  const gridDraft = periodGrid(chartFrom, chartTo, grain);
  const gridKey = `${grain}|${gridDraft.first}|${gridDraft.end}|${gridDraft.starts.length}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const grid = useMemo(() => gridDraft, [gridKey]);
  const indexAggregate = useMemo(() => aggregateUsage(pricedIndex, { filters, grain, grid }), [pricedIndex, filters, grain, grid]);
  const extraAggregate = useMemo(() => aggregateUsage(pricedExtra, { filters, grain, grid }), [pricedExtra, filters, grain, grid]);
  const report: UsageReport = useMemo(() => finishUsageReport([indexAggregate, extraAggregate], grid, grain), [indexAggregate, extraAggregate, grid, grain]);
  const { totals } = report;

  const providerSeries: StackedSeries[] = useMemo(() => report.providerOptions.map((item) => ({ id: item.id, label: item.label, slot: providerSlot(item.id) })), [report.providerOptions]);
  const chartPeriods = useMemo(() => {
    const build = (measure: (amounts: UsageAmounts) => number) => report.periods.map((period) => ({
      key: period.start, ...periodLabels(period.start, grain),
      values: providerSeries.map((series) => { const amounts = period.byProvider.get(series.id); return amounts ? measure(amounts) : 0; }),
    }));
    return { cost: build((amounts) => amounts.cost), tokens: build((amounts) => amounts.total) };
  }, [report.periods, providerSeries, grain]);

  const limits = source.limits ?? liveLimits;
  const scopeLabel = preset === "all" ? (span.earliest ? `All time · since ${new Date(span.earliest).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : "All time")
    : rangeTitle(chartFrom, Math.min(chartTo, preset === "custom" && range.toMs ? range.toMs : chartTo));
  const pricedShare = totals.total ? totals.pricedTokens / totals.total : 0;
  // Mythra OpenRouter requests older than the relay charges Mythra keeps.
  const chargesNotKept = Math.round(totals.chargesNotKeptRequests);
  const chargesKeptFrom = new Date(source.receiptsKeptFrom() ?? 0).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const hitRate = cacheHitRate(totals);
  const loading = rows === null && !queryFailed;
  const empty = !loading && totals.total === 0 && totals.requests === 0;
  const grainName = GRAINS.find((item) => item.id === grain)!.label.toLowerCase();

  // App colours follow the app (its place in the unfiltered range), not its rank after filtering.
  const clientSlots = useMemo(() => new Map(report.clientOptions.map((item, index) => [item.id, Math.min(6, index + 1)])), [report.clientOptions]);
  const clientSlot = (id: string) => clientSlots.get(id) ?? 6;
  const providerOptions = [{ value: "", label: "All providers" }, ...report.providerOptions.map((item) => ({ value: item.id, label: item.label }))];
  const clientOptions = [{ value: "", label: "All apps" }, ...report.clientOptions.map((item) => ({ value: item.id, label: item.label }))];

  const editPrice = (key: string | null) => {
    setEditingPrice(key);
    if (key && tab !== "prices") onTab?.("prices");
    // Scroll only the page's own scroller; scrollIntoView would also move its
    // clipped ancestors. Two frames: switching tabs renders the table first.
    if (key) requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = [...document.querySelectorAll<HTMLElement>(".usage-page-prices tr[data-price-key]")].find((item) => item.dataset.priceKey === key);
      const scroller = row && scrollParent(row);
      if (!row || !scroller) return;
      const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      scroller.scrollTo({ top: scroller.scrollTop + offset - scroller.clientHeight / 2, behavior: reduce ? "auto" : "smooth" });
    }));
  };

  const previewNote = preview && <p className="usage-page-preview" role="note">Preview data — not your usage.</p>;

  if (tab === "limits") return <div className="usage-page">
    {previewNote}
    <LimitsSection limits={limits} now={now} reported={reported} onRetryCredits={onRetryOpenRouterCredits} />
    {!preview && <SpendingLimits />}
  </div>;

  if (tab === "prices") return <div className="usage-page">
    {previewNote}
    <Card title="Model prices" note={<>USD per 1M tokens, for the models used in the range chosen on Spending ({scopeLabel}). Automatic prices use each model’s latest known rate, so past usage is an estimate. A custom price applies to every date.</>}
      className="usage-page-prices-card" actions={<PricingStatus onRefreshPricing={onRefreshPricing} openRouterPricingError={openRouterPricingError} explanation={PRICING_EXPLANATION} />}>
      {loading ? <div className="usage-page-empty"><PixelWorkingMark /><strong>Reading usage…</strong></div>
        : <PricesEditor models={report.models} editing={editingPrice} onEdit={editPrice} />}
    </Card>
  </div>;

  return <div className="usage-page">
    <div className="usage-page-head">
      <div className="usage-page-intro">
        <p>Every Claude Code and Codex session on this device — Mythra, T3 Code, the terminal and other apps — plus Mythra’s background helpers, like thread titles, and Cursor usage recorded by Mythra. Costs are API-equivalent <strong>estimates</strong>, not your bill, except for the OpenRouter charges Mythra captured.</p>
        {previewNote}
      </div>
      <ScanStatus status={status} error={error} now={now} preview={preview}
        onRescan={() => void rescan()} onRebuild={() => void rebuild()} />
    </div>

    <div className="usage-page-toolbar">
      <Segmented label="Date range" options={PRESETS} value={preset} onChange={setPreset} />
      {preset === "custom" && <div className="usage-page-custom">
        <label>From<input type="date" value={custom.from} max={today} onChange={(event) => setCustom({ ...custom, from: event.target.value })} /></label>
        <label>To<input type="date" value={custom.to} max={today} onChange={(event) => setCustom({ ...custom, to: event.target.value })} /></label>
      </div>}
      <div className="usage-page-filters">
        <AppSelectMenu value={providerFilter ?? ""} options={providerOptions} ariaLabel="Provider" portal onChange={(value) => setProviderFilter(value || null)} />
        <AppSelectMenu value={clientFilter ?? ""} options={clientOptions} ariaLabel="App" portal searchable={clientOptions.length > 8} onChange={(value) => setClientFilter(value || null)} />
      </div>
    </div>
    <p className="usage-page-scope">{scopeLabel}{(providerFilter || clientFilter) && <> · <button type="button" className="usage-page-link" onClick={() => { setProviderFilter(null); setClientFilter(null); }}>Clear filters</button></>}</p>

    {loading ? <div className="usage-page-empty"><PixelWorkingMark /><strong>Reading usage…</strong></div>
      : queryFailed ? <div className="usage-page-empty" role="alert">
        <strong>Couldn’t read usage for this range</strong>
        <p>{error}</p>
        <button type="button" className="secondary-button usage-page-small-button" onClick={retry}><RefreshCw size={14} aria-hidden="true" />Try again</button>
      </div>
      : empty ? <div className="usage-page-empty">
        <strong>{status.state === "scanning" && !status.records ? "Reading transcripts for the first time" : "No usage in this range"}</strong>
        <p>{status.state === "scanning" && !status.records ? "This can take a minute on a device with a long history. Totals fill in as files are read."
          : !isTauri() && !preview ? "The usage index reads transcripts on disk, so it needs the desktop app." : "Try a wider range, All time, or clear the filters."}</p>
      </div>
      : <>
        <div className="usage-page-stats" role="group" aria-label={`Summary · ${scopeLabel}`}>
          <Stat label="API cost" badge="Estimate" value={usd(totals.cost)}
            detail={<>{pricedShare >= 0.9995 || !totals.total ? "All usage priced" : `${share(totals.pricedTokens, totals.total)} of tokens priced`}
              {totals.billedRequests > 0 && ` · ${usd(totals.billedCost)} billed by OpenRouter`}</>} />
          <Stat label="Tokens" value={compact(totals.total)} detail={`${compact(inputTokens(totals))} in · ${compact(totals.output)} out`} />
          <Stat label="Requests" value={compact(totals.requests)} detail={totals.requests ? `${compact(totals.total / totals.requests)} tokens per request` : undefined} />
          <Stat label="Cache hit rate" value={hitRate === null ? "—" : `${Math.round(hitRate * 100)}%`} detail={`${compact(totals.cacheRead)} tokens read from cache`} />
          <Stat label="Cache savings" badge="Estimate" value={usd(totals.cacheSavings)} detail="vs. paying the input rate" />
        </div>
        {(report.unpriced.length > 0 || report.matchedTokens > 0) && <p className="usage-page-caption">
          {report.unpriced.length > 0 && `${compact(totals.unpricedTokens)} tokens have no known price and aren’t in the cost. `}
          {report.matchedTokens > 0 && `${compact(report.matchedTokens)} tokens are priced with a closely matching model’s rate, such as a vendor’s direct rate for a model used through OpenRouter. `}
          Past usage uses today’s rates.
        </p>}
        {(totals.approximateCost > 0 || chargesNotKept > 0) && <p className="usage-page-caption">
          {totals.approximateCost > 0 && `${usd(totals.approximateCost)} of the cost is approximate: OpenRouter charged only some of the requests Mythra sent in the same 15 minutes, and its charges can’t be matched to single requests, so they’re combined with the estimate for the rest. `}
          {chargesNotKept > 0 && `${whole(chargesNotKept)} OpenRouter ${chargesNotKept === 1 ? "request" : "requests"} from before ${chargesKeptFrom} ${chargesNotKept === 1 ? "shows an estimate" : "show estimates"}: Mythra keeps OpenRouter’s charges from that date on.`}
        </p>}

        <div className="usage-page-grid two">
          <Card title={`Cost by provider`} note={`Estimated · per ${grainName}`} className="usage-page-chart-card"
            actions={<Segmented label="Group by" options={GRAINS} value={grain} onChange={setGrain} disabled={grainReason} />}>
            {report.periods.length ? <UsageStackedChart label="Cost by provider" series={providerSeries} periods={chartPeriods.cost} format={usdShort} />
              : <p className="usage-page-none">Choose a coarser grouping to chart this range.</p>}
            <TableToggle>
              <table className="usage-page-table">
                <caption className="sr-only">Estimated cost and tokens per {grainName}</caption>
                <thead><tr><th scope="col">{GRAINS.find((item) => item.id === grain)!.label}</th>{providerSeries.map((series) => <th key={series.id} scope="col">{series.label}</th>)}<th scope="col">Total</th></tr></thead>
                <tbody>{report.periods.filter((period) => period.amounts.total > 0 || period.amounts.requests > 0).reverse().map((period) => <tr key={period.start}>
                  <th scope="row">{periodLabels(period.start, grain).long}</th>
                  {providerSeries.map((series) => <td key={series.id}>{usd(period.byProvider.get(series.id)?.cost ?? 0)}</td>)}
                  <td><strong>{usd(period.amounts.cost)}</strong><small>{compact(period.amounts.total)} tokens</small></td>
                </tr>)}</tbody>
              </table>
            </TableToggle>
          </Card>
          <Card title="Processed tokens" note={`By provider · per ${grainName}`} className="usage-page-chart-card">
            {report.periods.length ? <UsageStackedChart label="Processed tokens by provider" series={providerSeries} periods={chartPeriods.tokens} format={(value) => compact(value)} />
              : <p className="usage-page-none">Choose a coarser grouping to chart this range.</p>}
            <TableToggle>
              <table className="usage-page-table">
                <caption className="sr-only">Processed tokens per {grainName}</caption>
                <thead><tr><th scope="col">{GRAINS.find((item) => item.id === grain)!.label}</th>{providerSeries.map((series) => <th key={series.id} scope="col">{series.label}</th>)}<th scope="col">Total</th></tr></thead>
                <tbody>{report.periods.filter((period) => period.amounts.total > 0).reverse().map((period) => <tr key={period.start}>
                  <th scope="row">{periodLabels(period.start, grain).long}</th>
                  {providerSeries.map((series) => <td key={series.id}>{compact(period.byProvider.get(series.id)?.total ?? 0)}</td>)}
                  <td><strong>{compact(period.amounts.total)}</strong><small>{compact(period.amounts.requests)} requests</small></td>
                </tr>)}</tbody>
              </table>
            </TableToggle>
          </Card>
        </div>

        <div className="usage-page-grid three">
          <Card title="Tokens by type">
            <ShareList caption="Tokens by type" total={totals.total} format={compact}
              rows={TOKEN_PARTS.map((part) => ({ id: part.id, label: part.label, value: totals[part.id], slot: part.slot,
                detail: part.id === "cacheWrite" && totals.cacheWrite1h ? `${compact(totals.cacheWrite1h)} to the 1-hour cache`
                  : part.id === "output" && totals.reasoningOutput ? `${compact(totals.reasoningOutput)} reasoning` : undefined }))} />
          </Card>
          <Card title="Cost by type" note={totals.billedCost > 0 ? "Estimate, plus OpenRouter’s charges, which aren’t split by type" : "Estimate"}>
            <ShareList caption="Cost by type" total={totals.cost} format={usd}
              rows={[...TOKEN_PARTS.map((part) => ({ id: part.id, label: part.label, value: totals[part.cost], slot: part.slot })),
                ...(totals.billedCost > 0 ? [{ id: "billed", label: "Billed by OpenRouter", value: totals.billedCost, slot: 5 }] : [])]} />
          </Card>
          <Card title="Cost by speed" note="Service tier the provider reported">
            <ShareList caption="Cost by speed" total={totals.cost} format={usd}
              rows={report.tiers.map((tier) => ({ id: tier.id, label: tier.label, value: tier.amounts.cost, slot: TIER_SLOTS[tier.id] ?? 5,
                ...(!tier.amounts.pricedTokens && tier.amounts.total ? { display: "Unpriced" } : {}),
                detail: tier.amounts.unpricedTokens ? `${compact(tier.amounts.unpricedTokens)} tokens unpriced` : `${compact(tier.amounts.total)} tokens` }))} />
          </Card>
        </div>

        <Card title="Models" note="Most expensive first · token counts are disjoint: input + cache read + cache write + output = total">
          <ModelsTable models={report.models} totalCost={totals.cost} />
        </Card>

        <div className="usage-page-grid two">
          <Card title="Apps" note="Which app ran each session">
            <GroupTable groups={report.clients} total={totals} firstColumn="App" slotOf={clientSlot} />
          </Card>
          <Card title="Providers">
            <GroupTable groups={report.providers} total={totals} firstColumn="Provider" slotOf={providerSlot} />
          </Card>
        </div>

        {report.unpriced.length > 0 && <Card title="Unpriced usage" note={`${compact(totals.unpricedTokens)} tokens have no known price, so they aren’t in the cost.`} className="usage-page-unpriced">
          <ul className="usage-page-unpriced-list">
            {report.unpriced.map((entry) => <li key={entry.key}>
              <span><strong>{modelDisplayName(entry.model)}{entry.tier !== "standard" && ` · ${tierLabel(entry.tier)}`}</strong><small>{providerLabel(entry.provider)} · {entry.reason}</small></span>
              <span className="usage-page-unpriced-tokens">{compact(entry.tokens)} tokens<small>{whole(entry.requests)} requests</small></span>
              <button type="button" className="secondary-button usage-page-small-button" onClick={() => editPrice(entry.key)}>Set price</button>
            </li>)}
          </ul>
        </Card>}
      </>}

  </div>;
}

export default UsagePage;
