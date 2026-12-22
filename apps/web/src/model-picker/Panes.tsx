// The model picker's two panes (decisions/0017): the rail of providers with Favorites on top, and
// beside it a search over every provider and the models of what's picked in the rail.
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { accountLabel, type Model, type Provider, unavailable } from "../composer/binding.ts";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { usePickerClose } from "../ui/Picker/index.ts";
import type { Favorites, ModelRef } from "./favorites.ts";
import { onPanesKey } from "./keys.ts";
import styles from "./ModelPicker.module.css";
import { FAVORITES, Rail } from "./Rail.tsx";
import { Row } from "./Row.tsx";
import { favoriteRows, type ModelRow, providerRows, type Rows, searchRows } from "./rows.ts";

/** A choice that isn't a model ("Same as Threads"), above the list in every pane. */
export interface Inherit {
  label: string;
  icon?: ReactNode | undefined;
  sub?: string | undefined;
  note?: string | undefined;
  checked: boolean;
  onPick: () => void;
}

const INHERIT = "inherit";

export function Panes({
  providers,
  models,
  value,
  favorites,
  inherit,
  note,
  onPick,
}: {
  providers: readonly Provider[];
  models: ReadonlyMap<string, readonly Model[]>;
  value: ModelRef | null;
  favorites: Favorites;
  inherit?: Inherit | undefined;
  /** A word beside a model ("cheapest"). */
  note?: ((ref: ModelRef) => string | undefined) | undefined;
  onPick: (provider: Provider, model: Model) => void;
}) {
  const close = usePickerClose();
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // Opens where the current model is: Favorites when it's starred, else its provider.
  const [view, setView] = useState<string>(() => {
    if (value && favorites.has(value)) return FAVORITES;
    const start = providers.find((p) => p.id === value?.provider);
    return (start ?? providers.find((p) => !unavailable(p)) ?? providers[0])?.id ?? FAVORITES;
  });
  const [focused, setFocused] = useState<string>();

  const searching = query.trim() !== "";
  const provider = providers.find((p) => p.id === view);
  const { rows, total } = listed();
  function listed(): Rows {
    if (searching) return searchRows(query, providers, models);
    if (!provider) return favoriteRows(favorites.list, providers, models);
    return providerRows(
      provider,
      models,
      value?.provider === provider.id ? value.model : undefined,
    );
  }

  const isChosen = (r: ModelRow) =>
    !inherit?.checked && r.provider.id === value?.provider && r.id === value.model;
  const top = searching ? undefined : inherit;
  const keys = [...(top ? [INHERIT] : []), ...rows.map((r) => r.key)];
  const chosen = top?.checked ? INHERIT : searching ? undefined : rows.find(isChosen)?.key;
  // The list's Tab stop, where ↓ from the search field lands too.
  const stop = focused && keys.includes(focused) ? focused : (chosen ?? keys[0]);
  const first = searching ? rows.find((r) => !r.why) : undefined;

  // A pane opens with the current model in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the pane changes
  useLayoutEffect(() => {
    root.current
      ?.querySelector('[data-mp-main][aria-current="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [view]);
  // Unstarring a model in Favorites removes its row, and the focus with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the favorites change
  useEffect(() => {
    if (document.activeElement === document.body) search.current?.focus();
  }, [favorites.list]);

  function pick(r: ModelRow) {
    if (r.why || !r.model) return;
    if (!isChosen(r)) onPick(r.provider, r.model);
    close();
  }
  function show(next: string) {
    setQuery("");
    setFocused(undefined);
    setView(next);
  }

  const why = provider && !searching ? unavailable(provider) : undefined;
  const title = searching
    ? "All providers"
    : provider
      ? `${providerName(provider)} · ${accountLabel(provider)}`
      : "Favorites";
  function status(): string | null {
    if (total > rows.length)
      return `Showing ${rows.length} of ${total}. ${searching ? "Type more" : "Search"} to narrow the list.`;
    if (rows.length) return null;
    if (searching) return `No model matches “${query.trim()}”.`;
    if (provider) return why ? null : "Loading models…";
    return favorites.list.length
      ? "None of your favorites can be used here."
      : "No favorites yet. Star a model to keep it here.";
  }

  function modelRow(r: ModelRow) {
    const ref = { provider: r.provider.id, model: r.id };
    const from = provider && !searching ? undefined : providerName(r.provider);
    // A provider's own pane says how it's billed in its title.
    const billed = from && r.provider.auth.billing === "apiKey" ? "API key" : undefined;
    const sub = [from, note?.(ref) ?? billed].filter(Boolean).join(" · ");
    return (
      <Row
        key={r.key}
        label={r.label}
        icon={from ? <ProviderLogo provider={r.provider} /> : undefined}
        sub={(r.model ? sub : r.why) || undefined}
        checked={isChosen(r)}
        why={r.why}
        stop={stop === r.key}
        next={r === first}
        onFocus={() => setFocused(r.key)}
        onPick={() => pick(r)}
        star={{
          on: favorites.has(ref),
          blocked: favorites.blocked(ref),
          toggle: () => favorites.toggle(ref),
        }}
      />
    );
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: moves focus between the controls inside
    <div
      ref={root}
      className={styles.panes}
      onKeyDown={(e) => onPanesKey(e, () => first && pick(first))}
    >
      <Rail
        providers={providers}
        view={provider ? view : FAVORITES}
        searching={searching}
        panelId={panelId}
        onView={show}
      />
      <div id={panelId} role="tabpanel" aria-label={title} className={styles.pane}>
        <div className={styles.search}>
          <input
            ref={search}
            type="search"
            data-autofocus=""
            data-mp-search=""
            aria-label="Search all models"
            placeholder="Search all models"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setFocused(undefined);
            }}
          />
        </div>
        <div className={styles.scroll}>
          {top && (
            <ul aria-label="Default" className={styles.lead}>
              <Row
                label={top.label}
                icon={top.icon}
                sub={top.sub}
                checked={top.checked}
                stop={stop === INHERIT}
                onFocus={() => setFocused(INHERIT)}
                onPick={() => {
                  if (!top.checked) top.onPick();
                  close();
                }}
              />
              {top.note && <li className={styles.note}>{top.note}</li>}
            </ul>
          )}
          <div className={styles.title}>{title}</div>
          {why && <p className={styles.note}>{why}</p>}
          <ul aria-label="Models" className={styles.list}>
            {rows.map(modelRow)}
          </ul>
          <p className={styles.note} role="status">
            {status()}
          </p>
          {favorites.error && (
            <p className={styles.note} role="alert">
              Your favorites weren't saved: {favorites.error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
