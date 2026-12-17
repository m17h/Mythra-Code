import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Clock3, Gauge, X } from "lucide-react";
import { compactWindowName, hasUsageCountdown, selectedUsageWindow, usageFreshnessText, usageResetText, usageWindowPace, windowUsedPercent, type AccountUsageView, type ProviderHeaderUsageView } from "../lib/providerUsage";
import { ProviderMark } from "./ui/ProviderMark";
import { UsagePaceNote, UsagePaceTrack } from "./UsagePace";
import "./UsagePopover.css";
import { usePopoverFade } from "../hooks/usePopoverFade";

/**
 * Opening asks for a fresh reading rather than rendering the last one blindly:
 * looking at the panel is the clearest signal that the number on screen is the
 * one the user cares about right now. The request is throttled upstream, so a
 * hover sweep or a panel opened twice in a row costs a single round trip.
 */
export function UsagePopover({ provider, usage, header, selectedLabel, onSelect, onDetails, onConnect, onOpen, readStatus, variant = "chip" }: {
  provider: "openai" | "claude";
  /** `chip`: the top bar's chip, opening down. `meter`: the sidebar footer's
   * quota meter (01 P8), opening up. */
  variant?: "chip" | "meter";
  usage: AccountUsageView;
  header: ProviderHeaderUsageView;
  selectedLabel?: string;
  onSelect: (label: string) => void;
  onDetails: () => void;
  onConnect: () => void;
  onOpen?: () => void;
  readStatus?: string;
}) {
  const [mode, setMode] = useState<"closed" | "hover" | "pinned">("closed");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = useId();
  const open = mode !== "closed";
  const { ref: panelRef, present } = usePopoverFade(open);
  const apiBilling = usage.label === "OpenAI API key" || usage.label === "Anthropic API key";
  const heading = apiBilling ? usage.label : `${provider === "claude" ? "Claude Code" : "OpenAI"} usage`;
  const windows = usage.windows ?? [];
  const selected = selectedUsageWindow(windows, selectedLabel);
  const shownIn = variant === "meter" ? "Sidebar shows" : "Top bar shows";
  const [now, setNow] = useState(Date.now);
  const readingAge = usageFreshnessText(usage.updatedAt, now);
  const freshness = provider === "claude"
    ? readingAge.replace(/^(?:Last updated|Updated)/, "Read from Claude Code")
    : readingAge;
  // A bare "Updated" adds nothing next to the reading's own age line.
  const displayedReadStatus = readStatus === "Updated"
    ? freshness ? "" : provider === "claude" ? "Read from Claude Code" : readStatus
    : readStatus;
  // Both the countdown and the reading age are minute-resolution, so the clock
  // only runs when one of them is actually on screen.
  const paces = windows.map((window) => usageWindowPace(window, now));
  const ticking = open && (Boolean(usage.updatedAt) || windows.some(hasUsageCountdown) || paces.some(Boolean));
  useEffect(() => {
    if (!ticking) return;
    const refresh = () => { if (!document.hidden) setNow(Date.now()); };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [ticking]);
  const clearTimer = () => { clearTimeout(timerRef.current); timerRef.current = undefined; };
  const close = (restoreFocus = false) => {
    clearTimer();
    if (restoreFocus || panelRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    setMode("closed");
  };

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  useEffect(() => {
    if (open) onOpenRef.current?.();
  }, [open, panelRef]);


  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        clearTimeout(timerRef.current);
        if (panelRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
        setMode("closed");
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // An incidental hover must not disable the app's stop-turn shortcut.
      // An explicitly opened/focused panel, however, owns its dismissal key.
      if (mode === "pinned" || panelRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        event.stopPropagation();
      }
      clearTimeout(timerRef.current);
      setMode("closed");
      if (panelRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [mode, open, panelRef]);

  useEffect(() => {
    if (mode === "pinned") {
      (panelRef.current?.querySelector<HTMLButtonElement>(".usage-popover-segments > button.selected")
        ?? panelRef.current?.querySelector<HTMLButtonElement>("button"))?.focus();
    }
  }, [mode, panelRef]);

  return (
    <div className={`usage-popover-anchor${variant === "meter" ? " is-meter" : ""}`} ref={rootRef}
      onFocusCapture={clearTimer}
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") return;
        clearTimer();
        if (mode === "closed") {
          if (present) setMode("hover");
          else timerRef.current = setTimeout(() => setMode("hover"), 200);
        }
      }}
      onPointerLeave={() => {
        clearTimer();
        if (mode === "hover" && !panelRef.current?.contains(document.activeElement)) {
          timerRef.current = setTimeout(() => setMode("closed"), 180);
        }
      }}
    >
      <button ref={triggerRef} className={variant === "meter" ? `sb-quota ${provider}` : `topbar-usage-chip ${provider}`} type="button"
        aria-label={`Quota: ${usage.label}, ${header.text}. Open quota details`}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => { clearTimer(); if (mode === "pinned") close(true); else setMode("pinned"); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); clearTimer(); setMode("pinned"); }
        }}
      >
        {variant === "meter"
          ? <QuotaMeterFace provider={provider} header={header} window={selected} />
          : <><Gauge size={14} aria-hidden="true" /><UsageChipText text={header.text} /><ChevronDown size={12} aria-hidden="true" /></>}
      </button>
      {present && <div ref={panelRef} id={id} className="usage-popover" style={{ opacity: 0 }} role="dialog" aria-hidden={!open || undefined} inert={!open || undefined} aria-label={apiBilling ? `${usage.label} billing details` : `${provider === "claude" ? "Claude Code" : "OpenAI"} usage details`}>
        <div className="usage-popover-heading">
          <div><strong>{heading}</strong><small>{apiBilling ? "API billing · pay per token" : usage.planLabel || "Subscription limits"}</small></div>
          <button type="button" className="icon-button" aria-label="Close usage details" onClick={() => close(true)}><X size={16} /></button>
        </div>
        {/* O16: the meters are plain information; which one the top bar shows
            is a separate, small choice in the footer. */}
        {windows.length ? <ul className="usage-popover-windows" aria-label="Limits">
          {windows.map((window, index) => <li key={`${window.label}-${index}`} className="usage-popover-window">
            <span className="usage-popover-window-body">
              <span className="usage-popover-window-heading"><strong>{window.label}</strong><b>{window.percentLabel}</b></span>
              <UsagePaceTrack className="usage-popover-track" label={window.label} percent={window.percent} percentLabel={window.percentLabel} pace={paces[index]} />
              <small><Clock3 size={12} aria-hidden="true" />{usageResetText(window, now)}</small>
              <UsagePaceNote pace={paces[index]} />
            </span>
          </li>)}
        </ul> : <p className="usage-popover-empty">{usage.summary}</p>}
        {displayedReadStatus && <p className="usage-popover-note" role="status">{displayedReadStatus}</p>}
        {freshness && <p className="usage-popover-note">{freshness}</p>}
        {provider === "claude" && freshness && <p className="usage-popover-note">Claude Code may return a cached reading.</p>}
        <p className="usage-popover-note">{apiBilling
          ? `Remaining API credits are unavailable in Mythra Code. Check ${provider === "claude" ? "the Claude Console" : "the OpenAI dashboard"} for billing details.`
          : "Provider-reported limits, shared across devices."}</p>
        <div className="usage-popover-footer">
          <button type="button" className="usage-popover-details" onClick={() => { close(); if (header.needsConnection) onConnect(); else onDetails(); }}>
            {header.needsConnection ? "Models & accounts" : "More usage details"}
          </button>
          {windows.length > 1 && <div className="usage-popover-show">
            <span id={`${id}-show`}>{shownIn}</span>
            <div className="usage-popover-segments" role="radiogroup" aria-labelledby={`${id}-show`}
              onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const current = Math.max(0, windows.indexOf(selected ?? windows[0]));
                const next = event.key === "Home" ? 0 : event.key === "End" ? windows.length - 1
                  : (current + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1) + windows.length) % windows.length;
                clearTimer(); setMode("pinned"); onSelect(windows[next].label);
                requestAnimationFrame(() => panelRef.current?.querySelectorAll<HTMLButtonElement>(".usage-popover-segments > button")[next]?.focus());
              }}>
              {windows.map((window, index) => <button key={`${window.label}-${index}`} type="button" role="radio"
                aria-checked={window === selected} tabIndex={window === selected ? 0 : -1}
                className={window === selected ? "selected" : ""}
                aria-label={`Show ${window.label} in ${variant === "meter" ? "the sidebar" : "top bar"}`}
                onClick={() => { clearTimer(); setMode("pinned"); onSelect(window.label); }}>{window.label}</button>)}
            </div>
          </div>}
        </div>
      </div>}
    </div>
  );
}

/**
 * "5h · 62% left" in parts, so a tight top bar can drop the window name. The
 * figure and its "left"/"used" word always stay together; when even that does
 * not fit, the whole chip moves into the … menu (M03, round 6). The full text
 * remains in the chip's accessible name.
 */
export function UsageChipText({ text }: { text: string }) {
  const split = text.indexOf(" · ");
  const windowName = split > 0 ? text.slice(0, split) : "";
  const value = split > 0 ? text.slice(split + 3) : text;
  const figure = /^(\S+%)(\s.+)?$/.exec(value);
  return <span className="usage-chip-text">
    {windowName && <span className="usage-chip-window">{windowName} · </span>}
    {figure ? <><span className="usage-chip-value">{figure[1]}</span>{figure[2] && <span className="usage-chip-suffix">{figure[2]}</span>}</> : <span className="usage-chip-value">{value}</span>}
  </span>;
}

/**
 * The sidebar footer's quota meter (01 P8): provider mark, the share left,
 * a 28×4 bar and the window's name. The bar turns orange under 20% left and
 * red under 5%; the figure always says it in words too (the button's name).
 */
function QuotaMeterFace({ provider, header, window }: { provider: "openai" | "claude"; header: ProviderHeaderUsageView; window?: import("../lib/providerUsage").AccountUsageWindowView }) {
  if (header.needsConnection || !window) return <>
    <ProviderMark provider={provider} size={14} />
    <span className="sb-quota-text">{header.needsConnection ? "Connect" : header.text}</span>
  </>;
  const used = windowUsedPercent(window);
  const left = used === null ? null : Math.max(0, Math.min(100, Math.round(100 - used)));
  const level = left === null ? "" : left < 5 ? "danger" : left < 20 ? "low" : "";
  return <>
    <ProviderMark provider={provider} size={14} />
    <span className="sb-quota-figure ui-num">{left === null ? window.percentLabel : `${left}%`}</span>
    {left !== null && <span className="sb-quota-bar" data-level={level || undefined}><span style={{ width: `${left}%` }} /></span>}
    {meterWindowName(window.label) && <span className="sb-quota-window">{meterWindowName(window.label)}</span>}
  </>;
}

/** "5h", "Weekly", "Session": the meter has room for a word, the panel has the full name. */
function meterWindowName(label: string): string {
  const short = compactWindowName(label).replace(/^current\s+/i, "").replace(/\s*\(.*\)\s*$/, "");
  // A longer name ("Session") would squeeze Settings; the panel names it.
  return short && short.length <= 6 ? short[0].toUpperCase() + short.slice(1) : "";
}

/** A quota or credit reading with no panel (OpenRouter credits): opens Usage. */
export function UsageMeterButton({ text, title, needsConnection, onClick }: { text: string; title: string; needsConnection?: boolean; onClick: () => void }) {
  return <button type="button" className="sb-quota" title={title} onClick={onClick}
    aria-label={`${title}. ${needsConnection ? "Open Models & accounts" : "Open usage details"}`}>
    <Gauge size={14} aria-hidden="true" />
    <span className="sb-quota-text">{text}</span>
  </button>;
}
