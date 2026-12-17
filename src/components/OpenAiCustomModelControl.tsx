import { withShortcut } from "../lib/shortcuts";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, Gauge, Search } from "lucide-react";
import { EffortSlider, effortFlairStyle } from "./effortFlair";
import { EmptyState } from "./EmptyState";
import { ModelCatalogHeader } from "./ModelCatalogHeader";
import { OPENAI_CUSTOM_NAME, openAiCustomModelDetail, openAiCustomModelError, type OpenAiCustomModel } from "../lib/openaiCustom";
import type { ReasoningEffort } from "./ModelPowerControl";
import { ExperientialLogo, ProviderLogo } from "./BrandLogos";
import type { ModelFavoriteProps } from "./ModelFavoriteStar";
import { ModelCatalogRow } from "./ModelCatalogRow";
import { favoriteCount, sortByFavorites } from "../lib/modelFavorites";
import { closesModelMenu } from "../lib/composerMenus";
import { useMenuKeyboard } from "../hooks/useMenuKeyboard";

// Nothing is known about these models, so the first stop sends no effort.
const EFFORTS: Array<{ value: ReasoningEffort; label: string }> = [
  { value: "default", label: "Default" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra" },
  { value: "max", label: "Max" },
];

export function OpenAiCustomModelControl({
  model,
  models,
  effort,
  loading,
  error,
  ready,
  providerControl,
  favorites = [],
  onToggleFavorite,
  onRefresh,
  onModel,
  onEffort,
}: ModelFavoriteProps & {
  model: string;
  models: OpenAiCustomModel[];
  effort: ReasoningEffort;
  loading: boolean;
  error: string;
  ready: boolean;
  providerControl?: ReactNode;
  onRefresh: () => void;
  onModel: (model: string) => void;
  onEffort: (effort: ReasoningEffort) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const normalizedQuery = query.trim().toLowerCase();
  // The thread's model stays listed even when the endpoint's list can't be read.
  const catalog = useMemo<OpenAiCustomModel[]>(() => !model || models.some((entry) => entry.id === model) ? models
    : [{ id: model, added: false }, ...models], [model, models]);
  const filtered = useMemo(() => sortByFavorites(catalog.filter((entry) => (
    `${entry.id} ${entry.ownedBy ?? ""}`.toLowerCase().includes(normalizedQuery)
  )), favorites, (entry) => entry.id), [catalog, favorites, normalizedQuery]);
  const starredVisible = favoriteCount(filtered, favorites, (entry) => entry.id);
  const customModel = query.trim();
  const canUseCustom = !openAiCustomModelError(customModel, []) && !catalog.some((entry) => entry.id === customModel);
  const normalizedEffort = effort === "ultra" ? "max" : effort;
  const effortIndex = Math.max(0, EFFORTS.findIndex((entry) => entry.value === normalizedEffort));
  const fill = (effortIndex / (EFFORTS.length - 1)) * 100;

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (closesModelMenu(event, rootRef.current)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("click", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("click", close);
    };
  }, [open]);

  useEffect(() => { if (!open) setQuery(""); }, [open]);

  // Shared search-first menu contract (see useMenuKeyboard).
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuKeys = useMenuKeyboard({ open, setOpen, menuRef, triggerRef, searchRef, answersModelShortcut: true });
  const selectedLabel = model || "not selected";

  return (
    <div className="openrouter-control openai-custom-control" ref={rootRef} style={{ "--router-fill": `${fill}%` } as CSSProperties}>
      {providerControl}
      <div className={`openrouter-picker ${open ? "open" : ""}`}>
        <button ref={triggerRef} type="button" className="openrouter-trigger" aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} aria-label={`${OPENAI_CUSTOM_NAME} model: ${selectedLabel}`} title={withShortcut(`Model: ${selectedLabel}`, "modelPicker")} onPointerDown={menuKeys.onTriggerPointerDown} onClick={() => setOpen((value) => !value)} onKeyDown={menuKeys.onTriggerKeyDown}>
          <span className="openrouter-logo openai-custom-logo"><ExperientialLogo size={13} /></span>
          <span className="openrouter-trigger-copy">
            <small>Model</small>
            <strong>{model || "Choose a model"}</strong>
            <em>{models.length ? `${models.length} model${models.length === 1 ? "" : "s"} available` : "Add a model by ID"}</em>
          </span>
          <ChevronDown size={16} />
        </button>

        <div className="openrouter-menu openai-custom-model-menu" inert={!open || undefined} onKeyDown={menuKeys.onMenuKeyDown}>
          <ModelCatalogHeader provider={OPENAI_CUSTOM_NAME} heading={normalizedQuery ? `${filtered.length} matches` : `${catalog.length} available`} description={favorites.length ? "Favorites first · your models, then the gateway’s" : "Your models, then the gateway’s"} loading={loading} onRefresh={onRefresh} />
          <div className="openrouter-search-row">
            <Search size={14} />
            <input ref={searchRef} aria-label={`Search ${OPENAI_CUSTOM_NAME} models`} aria-controls={menuId} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search or enter a model ID…" />
          </div>
          <div ref={menuRef} id={menuId} className="openrouter-options" role="menu" aria-label={`${OPENAI_CUSTOM_NAME} model selector`}>
            {filtered.map((entry, entryIndex) => (
              <ModelCatalogRow
                key={entry.id}
                id={entry.id}
                name={entry.id}
                detail={openAiCustomModelDetail(entry)}
                art={<span className="openrouter-provider-mark"><ProviderLogo provider="openai_custom" size={12} /></span>}
                selected={entry.id === model}
                groupEnd={starredVisible > 0 && entryIndex === starredVisible - 1}
                ariaLabel={entry.id}
                favorite={onToggleFavorite ? favorites.includes(entry.id) : undefined}
                onToggleFavorite={onToggleFavorite}
                onSelect={() => menuKeys.select(() => onModel(entry.id))}
              />
            ))}
            {canUseCustom && <button type="button" role="menuitemradio" aria-checked={false} tabIndex={-1} className="custom-model-option" onClick={() => menuKeys.select(() => { onModel(customModel); setQuery(""); })}><span className="openrouter-provider-mark">+</span><span><strong>Use this model ID</strong><small>{customModel}</small></span></button>}
            {!loading && filtered.length === 0 && !canUseCustom && <EmptyState variant="compact" className="model-menu-empty" icon={Search} role={normalizedQuery ? "status" : undefined} title={normalizedQuery ? "No matching models" : "No models yet"} text={ready ? "Type a model ID above, or add one in Settings → Models & accounts." : "Add an API key in Settings → Models & accounts."} />}
          </div>
          {error && <div className="openrouter-catalog-warning" role={open ? "status" : undefined}>{error}</div>}
        </div>
      </div>

      <div className={`openrouter-reasoning ${effortIndex === EFFORTS.length - 1 ? "effort-max" : ""}`} style={effortFlairStyle(effortIndex, EFFORTS.length)}>
        <div className="openrouter-reasoning-heading"><Gauge size={14} /><span>Reasoning</span><strong key={EFFORTS[effortIndex].value}>{EFFORTS[effortIndex].label}</strong></div>
        <EffortSlider variant="router" index={effortIndex} count={EFFORTS.length} effortValues={EFFORTS.map((entry) => entry.value)} ariaLabel={`${OPENAI_CUSTOM_NAME} reasoning effort`} valueText={EFFORTS[effortIndex].value === "default" ? "Default, the model decides" : EFFORTS[effortIndex].label} onIndex={(next) => onEffort(EFFORTS[next].value)} />
        <div className="openrouter-reasoning-labels" aria-hidden="true">{EFFORTS.map((entry, index) => <span key={entry.value} className={index === effortIndex ? "active" : ""}>{entry.label}</span>)}</div>
      </div>
    </div>
  );
}
