import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronRight, RefreshCw, Search, Star, X } from "lucide-react";
import type { Provider } from "../../types";
import { OPEN_MODEL_PICKER_EVENT, withShortcut } from "../../lib/shortcuts";
import { favoriteCount } from "../../lib/modelFavorites";
import { visibleModelTrigger } from "../../hooks/useMenuKeyboard";
import { PixelStatus, ProviderMark, portalHostFor, providerName, showInTopLayer, supportsTopLayer, useAnchoredPosition, useOutsidePress } from "../ui";
import { defaultRank, rankByFavorites, type SwitcherCatalog, type SwitcherModel } from "./models";

/** One provider in the switcher's left pane. */
export interface SwitcherEntry {
  id: Provider;
  catalog: SwitcherCatalog & { selectedName?: string };
  /** Why it can't be used right now (signed out, not set up). Picking explains it. */
  issue?: string;
}

const SEARCH_DEBOUNCE_MS = 350;
const SEARCH_THRESHOLD = 6;
const ROW_SELECTOR = "[data-switcher-row]";

/** Where the panel portals: inside the shell, resolved after commit. */
function usePortalHost(open: boolean, triggerRef: React.RefObject<HTMLElement | null>): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setHost(open && triggerRef.current ? portalHostFor(triggerRef.current) : null);
  }, [open, triggerRef]);
  return open ? host : null;
}

/**
 * The composer's one model control (03 P1 #2, P2): a content-sized trigger
 * showing the provider mark and the model name, opening a two-pane menu with
 * providers on the left and the chosen provider's models on the right.
 * Hovering a provider changes nothing: click it (or use the arrow keys) to
 * list its models.
 * Picking a model under another provider switches both at once.
 *
 * Keys: ↑/↓ within a pane, ←/→ between panes, typing filters, Enter picks,
 * F stars the focused model, Escape closes and returns to the trigger. ⇧⌘M
 * opens it with focus on the current model.
 */
export function ModelSwitcher({
  provider,
  entries,
  threadStarted,
  providerLock,
  disabled,
  defaultLabel,
  onPick,
  onIssue,
  onOpenDefaults,
}: {
  provider: Provider;
  entries: SwitcherEntry[];
  threadStarted: boolean;
  /** Other providers can't be chosen now (a run is working, no project). */
  providerLock?: string;
  disabled?: boolean;
  /** "OpenAI · GPT-5.6 Sol": what new threads start with. */
  defaultLabel: string;
  onPick: (provider: Provider, model: string) => void;
  /** Unused: picking a provider row only lists its models. Kept so callers needn't change. */
  onProvider?: (provider: Provider) => void;
  onIssue: (message: string) => void;
  onOpenDefaults: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [viewed, setViewed] = useState<Provider>(provider);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const openedBy = useRef<"pointer" | "keyboard">("pointer");
  const id = useId();
  const current = entries.find((entry) => entry.id === provider) ?? entries[0];
  const shown = entries.find((entry) => entry.id === viewed) ?? current;
  const catalog = shown?.catalog;
  const currentName = current?.catalog.selectedName || current?.catalog.selectedId || "Choose a model";
  const label = providerName(provider);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!open) return;
    setViewed(provider);
    setQuery("");
    setShowAll(false);
  }, [open, provider]);
  useEffect(() => { setQuery(""); setShowAll(false); }, [viewed]);

  useOutsidePress(open, [triggerRef, panelRef], () => close(false));
  const { style, placement } = useAnchoredPosition(open, triggerRef, panelRef, { placement: "top", align: "start" });
  const host = usePortalHost(open, triggerRef);

  // ⇧⌘M: the first visible model trigger answers and opens on the current model.
  useEffect(() => {
    const onRequest = (event: Event) => {
      const trigger = triggerRef.current;
      if (!trigger || event.defaultPrevented || disabled || visibleModelTrigger() !== trigger) return;
      event.preventDefault();
      openedBy.current = "keyboard";
      if (open) focusRow("selected");
      else setOpen(true);
    };
    window.addEventListener(OPEN_MODEL_PICKER_EVENT, onRequest);
    return () => window.removeEventListener(OPEN_MODEL_PICKER_EVENT, onRequest);
  });

  const rows = useMemo<SwitcherModel[]>(() => {
    if (!catalog) return [];
    const withSelected = catalog.selectedId && !catalog.models.some((entry) => entry.id === catalog.selectedId)
      ? [{ id: catalog.selectedId, name: catalog.selectedName || catalog.selectedId, detail: "Saved model" }, ...catalog.models]
      : catalog.models;
    const ordered = rankByFavorites(withSelected, catalog.favorites);
    return (catalog.rank ?? defaultRank)(ordered, query);
  }, [catalog, query]);
  const searchable = Boolean(catalog && (catalog.search === "always" || catalog.models.length > SEARCH_THRESHOLD));
  const limit = catalog?.browseLimit;
  const visible = limit && !query.trim() && !showAll ? rows.slice(0, limit) : rows;
  const hidden = rows.length - visible.length;
  const starred = favoriteCount(visible, catalog?.favorites ?? [], (entry) => entry.id);
  const custom = catalog?.custom && query.trim() ? catalog.custom(query) : null;

  // OpenRouter looks a typed slug up after a pause; the rest filter locally.
  // The catalog object is rebuilt on every app render (a streaming turn
  // renders often), so the timer keys on whether it can look up, not on the
  // object, or it would restart before it ever fired.
  const onQueryRef = useRef(catalog?.onQuery);
  onQueryRef.current = catalog?.onQuery;
  const canQuery = Boolean(catalog?.onQuery);
  useEffect(() => {
    if (!open || !canQuery || !query.trim()) return;
    const timer = window.setTimeout(() => onQueryRef.current?.(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [canQuery, open, query]);

  function panes() {
    const panel = panelRef.current;
    return {
      providers: Array.from(panel?.querySelectorAll<HTMLElement>(`[data-switcher-pane="providers"] ${ROW_SELECTOR}`) ?? []),
      models: Array.from(panel?.querySelectorAll<HTMLElement>(`[data-switcher-pane="models"] ${ROW_SELECTOR}`) ?? []),
    };
  }
  function focusRow(which: "selected" | "first" | "provider") {
    requestAnimationFrame(() => {
      const { providers, models } = panes();
      if (which === "provider") { (providers.find((row) => row.dataset.provider === viewed) ?? providers[0])?.focus(); return; }
      const target = which === "selected" ? models.find((row) => row.getAttribute("aria-checked") === "true") ?? models[0] : models[0];
      (target ?? searchRef.current ?? providers[0])?.focus();
    });
  }

  // Initial focus: the filter for a pointer open, the current model otherwise.
  useEffect(() => {
    if (!open) return;
    if (openedBy.current === "pointer" && searchable) requestAnimationFrame(() => searchRef.current?.focus());
    else focusRow("selected");
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = (row: SwitcherModel) => {
    if (!shown || row.disabled) return;
    if (shown.issue) { close(true); onIssue(shown.issue); return; }
    if (shown.catalog.intercept?.(row)) { close(true); return; }
    if (shown.id !== provider && providerLock) { onIssue(providerLock); return; }
    close(true);
    if (shown.id === provider && row.id === shown.catalog.selectedId) return;
    onPick(shown.id, row.id);
    shown.catalog.afterPick?.(row.id);
  };
  // Clicking (or Enter on) a provider only shows its models on the right;
  // nothing changes until a model is picked. Hovering never changes the list.
  const viewProvider = (entry: SwitcherEntry) => {
    setViewed(entry.id);
    if (entry.id !== provider && entry.issue) return;
    focusRow("selected");
  };

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const inSearch = target === searchRef.current;
    const pane = target.closest<HTMLElement>("[data-switcher-pane]")?.dataset.switcherPane;
    const { providers, models } = panes();
    const list = pane === "providers" ? providers : models;
    const at = list.indexOf(target);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") { close(false); return; }
    if (inSearch) {
      if (event.key === "ArrowDown") { event.preventDefault(); models[0]?.focus(); }
      else if (event.key === "Enter") {
        event.preventDefault();
        if (custom) pickCustom();
        else if (visible[0]) pick(visible[0]);
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (at < 0) { list[0]?.focus(); return; }
      if (event.key === "ArrowUp" && at === 0 && pane === "models" && searchRef.current) { searchRef.current.focus(); return; }
      const next = list[(at + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length];
      next?.focus();
      if (pane === "providers" && next?.dataset.provider) setViewed(next.dataset.provider as Provider);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const next = event.key === "Home" ? list[0] : list[list.length - 1];
      next?.focus();
      if (pane === "providers" && next?.dataset.provider) setViewed(next.dataset.provider as Provider);
      return;
    }
    if (event.key === "ArrowRight" && pane === "providers") { event.preventDefault(); focusRow("selected"); return; }
    if (event.key === "ArrowLeft" && pane === "models") { event.preventDefault(); focusRow("provider"); return; }
    if (pane === "models" && (event.key === "f" || event.key === "F") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const model = target.dataset.model;
      if (model && catalog?.onToggleFavorite && target.dataset.starrable === "true") { event.preventDefault(); catalog.onToggleFavorite(model); }
      return;
    }
    // Type to filter from anywhere in the models pane.
    if (pane === "models" && searchRef.current && event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && event.key !== " ") {
      event.preventDefault();
      setQuery((value) => value + event.key);
      searchRef.current.focus();
    }
  };

  const pickCustom = () => {
    if (!custom || !shown) return;
    pick({ id: custom.id, name: custom.id });
  };

  const triggerTitle = withShortcut(`${label} · ${currentName}. Change provider or model`, "modelPicker");
  return <>
    <button
      ref={triggerRef}
      type="button"
      className={`model-switcher-trigger${open ? " open" : ""}${current?.issue ? " unavailable" : ""}`}
      data-model-trigger=""
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      aria-label={`${label} model: ${currentName}`}
      title={triggerTitle}
      disabled={disabled}
      onPointerDown={() => { openedBy.current = "pointer"; }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter" && event.key !== " ") return;
        openedBy.current = "keyboard";
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); if (!open) setOpen(true); else focusRow("selected"); }
      }}
      onClick={() => setOpen((value) => !value)}
    >
      <ProviderMark provider={provider} size={14} />
      <span className="model-switcher-name">{currentName}</span>
      <ChevronDown className="model-switcher-chevron" size={12} aria-hidden="true" />
    </button>
    {open && host && createPortal(
      <div
        ref={(node) => { panelRef.current = node; showInTopLayer(node); }}
        id={id}
        role="dialog"
        aria-modal="false"
        aria-label="Choose a provider and model"
        className="model-switcher-panel"
        data-placement={placement}
        popover={supportsTopLayer ? "manual" : undefined}
        onKeyDown={onPanelKeyDown}
        style={{ position: "fixed", margin: 0, inset: "auto", ...style }}
      >
        <div className="model-switcher-panes">
          <div className="model-switcher-providers" role="menu" aria-label="Providers" data-switcher-pane="providers">
            <div className="model-switcher-pane-label" aria-hidden="true">Providers</div>
            {entries.map((entry) => {
              const selected = entry.id === provider;
              const locked = !selected && Boolean(providerLock);
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  aria-disabled={locked || undefined}
                  tabIndex={-1}
                  data-switcher-row=""
                  data-provider={entry.id}
                  className={`model-switcher-provider${entry.id === viewed ? " viewed" : ""}${selected ? " selected" : ""}${entry.issue ? " needs-setup" : ""}${locked ? " locked" : ""}`}
                  title={locked ? providerLock : entry.issue ?? (selected ? undefined : threadStarted ? `Hand off to ${providerName(entry.id)}` : undefined)}
                  onClick={() => viewProvider(entry)}
                >
                  <ProviderMark provider={entry.id} size={14} />
                  <span className="model-switcher-provider-name">{providerName(entry.id)}</span>
                  {selected ? <Check size={12} className="model-switcher-check" aria-hidden="true" /> : <span className={`model-switcher-dot${entry.issue ? " off" : ""}`} aria-hidden="true" />}
                  {!selected && <span className="sr-only">{entry.issue ? "Not set up" : "Ready"}</span>}
                </button>
              );
            })}
          </div>
          <div className="model-switcher-models" data-switcher-pane="models">
            {shown && catalog && <>
              <div className="model-switcher-head">
                <span className="model-switcher-heading"><strong>{providerName(shown.id)} models</strong><small> · {catalog.source}</small></span>
                {catalog.onRefresh && (
                  <button type="button" className="model-switcher-refresh" aria-label={`Refresh ${providerName(shown.id)} models`} title="Refresh the list" disabled={catalog.loading} onClick={() => catalog.onRefresh?.()}>
                    {catalog.loading ? <PixelStatus state="working" size="xs" label="Refreshing" /> : <RefreshCw size={13} aria-hidden="true" />}
                  </button>
                )}
              </div>
              {shown.id !== provider && (shown.issue || providerLock || threadStarted) && (
                <p className="model-switcher-note" role="note">
                  {shown.issue ?? providerLock ?? `Picking a model hands this thread off to ${providerName(shown.id)} in a new linked thread.`}
                </p>
              )}
              {shown.id === provider && shown.issue && <p className="model-switcher-note" role="note">{shown.issue}</p>}
              {searchable && (
                <div className="model-switcher-search">
                  <Search size={14} aria-hidden="true" />
                  <input
                    ref={searchRef}
                    aria-label={`Filter ${providerName(shown.id)} models`}
                    aria-controls={`${id}-models`}
                    value={query}
                    placeholder={catalog.searchPlaceholder ?? "Filter models…"}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  {catalog.searching && <PixelStatus state="working" size="xs" label="Searching" />}
                  {query && <button type="button" aria-label="Clear the filter" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><X size={13} aria-hidden="true" /></button>}
                </div>
              )}
              {catalog.warning && <p className="model-switcher-warning" role="status">{catalog.warning}</p>}
              <div className="model-switcher-list" id={`${id}-models`} role="menu" aria-label={`${providerName(shown.id)} models`}>
                {catalog.loading && !rows.length && <div className="model-switcher-skeleton" aria-label="Loading models" role="status">
                  <span /><span /><span />
                </div>}
                {custom && (
                  <button type="button" role="menuitem" tabIndex={-1} data-switcher-row="" className="model-switcher-row custom" onClick={pickCustom}>
                    <span className="model-switcher-row-name">{custom.label}</span>
                    <span className="model-switcher-row-detail mono">{custom.id}</span>
                  </button>
                )}
                {visible.map((row, index) => {
                  const selected = shown.id === provider && row.id === catalog.selectedId;
                  const favorite = catalog.favorites?.includes(row.id) ?? false;
                  const starrable = Boolean(catalog.onToggleFavorite) && !row.noFavorite;
                  return (
                    <div key={row.id} className={`model-switcher-row-wrap${starred > 0 && index === starred - 1 ? " favorite-group-end" : ""}`} role="none">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        aria-disabled={row.disabled || undefined}
                        tabIndex={-1}
                        data-switcher-row=""
                        data-model={row.id}
                        data-starrable={starrable}
                        className={`model-switcher-row${selected ? " selected" : ""}${row.disabled ? " disabled" : ""}`}
                        title={row.title}
                        onClick={() => pick(row)}
                      >
                        <span className="model-switcher-row-name">{row.name}</span>
                        {row.detail && <span className="model-switcher-row-detail">{row.detail}</span>}
                        {row.meta && <span className="model-switcher-row-meta">{row.meta}</span>}
                        <span className="model-switcher-row-check" aria-hidden="true">{selected && <Check size={14} />}</span>
                      </button>
                      {starrable && (
                        <button
                          type="button"
                          tabIndex={-1}
                          className={`model-switcher-star${favorite ? " on" : ""}`}
                          aria-pressed={favorite}
                          aria-label={`Favorite ${row.name}`}
                          title={favorite ? "Unfavorite (F)" : "Favorite (F)"}
                          onClick={(event) => { event.stopPropagation(); catalog.onToggleFavorite?.(row.id); }}
                        >
                          <Star size={13} aria-hidden="true" {...(favorite ? { fill: "currentColor" } : {})} />
                        </button>
                      )}
                    </div>
                  );
                })}
                {hidden > 0 && <button type="button" className="model-switcher-more" onClick={() => setShowAll(true)}>Show all {rows.length} models</button>}
                {!catalog.loading && !catalog.searching && !visible.length && !custom && (
                  <p className="model-switcher-empty" role="status">
                    {query.trim() ? <>No models match “{query.trim()}”. {catalog.emptyText}</> : catalog.emptyText ?? "No models are available."}
                  </p>
                )}
              </div>
            </>}
          </div>
        </div>
        <div className="model-switcher-foot">
          <span>New threads use <strong>{defaultLabel}</strong></span>
          <button type="button" className="model-switcher-defaults" onClick={() => { close(false); onOpenDefaults(); }}>
            Change default in Settings<ChevronRight size={12} aria-hidden="true" />
          </button>
        </div>
      </div>,
      host,
    )}
  </>;
}
