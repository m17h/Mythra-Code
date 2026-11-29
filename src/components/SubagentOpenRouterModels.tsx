import { useMemo } from "react";
import { Trash2 } from "lucide-react";
import { AppSelectMenu } from "./AppSelectMenu";
import { ProviderLogo } from "./BrandLogos";
import { EmptyState } from "./SettingsBits";
import { MAX_SUBAGENT_MODEL_HINTS, sanitizeSubagentOpenRouterModels } from "../lib/childAgents";
import type { OpenRouterModel } from "./OpenRouterModelControl";
import "./SubagentModelGuidance.css";
import "./SubagentOpenRouterModels.css";

/**
 * The exact OpenRouter models sub-agents may use. OpenRouter bills per token,
 * so it is opt-in: while this list is empty, the spawn tool never offers it.
 * Edits change the Settings draft; Save settings keeps them.
 */
export function SubagentOpenRouterModels({ value, catalog, ready, favorites, onToggleFavorite, onSearch, onOpenAccounts, onChange }: {
  value: string[];
  catalog: OpenRouterModel[];
  /** An OpenRouter API key is saved. */
  ready: boolean;
  favorites: string[];
  onToggleFavorite?: (model: string) => void;
  onSearch?: (query: string) => void;
  onOpenAccounts: () => void;
  onChange: (next: string[]) => void;
}) {
  const names = useMemo(() => new Map(catalog.map((entry) => [entry.id, entry.name || entry.id])), [catalog]);
  const full = value.length >= MAX_SUBAGENT_MODEL_HINTS;
  // Chosen models stay listed but can't be picked twice. Only namespaced IDs
  // the sanitizer keeps are offered, so Save never drops a pick.
  const options = useMemo(() => catalog
    .filter((entry) => sanitizeSubagentOpenRouterModels([entry.id]).length > 0)
    .map((entry) => {
      const chosen = value.includes(entry.id);
      return {
        value: entry.id,
        label: entry.name || entry.id,
        detail: chosen ? `Already added · ${entry.id}` : entry.id,
        keywords: entry.description,
        icon: <ProviderLogo provider="openrouter" size={15} />,
        disabled: chosen,
      };
    }), [catalog, value]);

  const add = (model: string) => {
    if (full || value.includes(model)) return;
    onChange(sanitizeSubagentOpenRouterModels([...value, model]));
  };

  return (
    <div className="model-guidance">
      {!ready && (
        <div className="openrouter-subagent-key" role="status">
          <span>No OpenRouter API key is saved, so sub-agents can&rsquo;t use these models yet.</span>
          <button type="button" className="secondary-button" onClick={onOpenAccounts}>Open Models &amp; accounts</button>
        </div>
      )}
      {value.length > 0 ? (
        <ul className="model-guidance-list" aria-label="OpenRouter models for sub-agents">
          {value.map((model) => {
            const name = names.get(model) ?? model;
            return (
              <li className="model-guidance-row openrouter-subagent-row" key={model}>
                <div className="model-guidance-model">
                  <ProviderLogo provider="openrouter" size={13} />
                  <span className="model-guidance-model-copy">
                    <strong>{name}</strong>
                    {name !== model && <small>{model}</small>}
                  </span>
                </div>
                <div className="model-guidance-actions">
                  <button
                    type="button"
                    className="model-guidance-icon model-guidance-remove"
                    aria-label={`Remove ${name}`}
                    title="Remove"
                    onClick={() => onChange(value.filter((current) => current !== model))}
                  ><Trash2 size={13} aria-hidden="true" /></button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : <EmptyState inline title="No OpenRouter models" detail="OpenRouter isn’t offered to sub-agents." />}
      {full
        ? <p className="worker-empty">You have reached the {MAX_SUBAGENT_MODEL_HINTS}-model limit. Remove one to add another.</p>
        : (
          <AppSelectMenu
            ariaLabel="Add an OpenRouter model for sub-agents"
            portal
            value=""
            options={options}
            placeholder="Add an OpenRouter model…"
            searchable
            favorites={favorites}
            {...(onToggleFavorite ? { onToggleFavorite } : {})}
            {...(onSearch ? { onSearch } : {})}
            emptyMessage={ready
              ? "No OpenRouter models are available. Refresh the catalog in Models & accounts."
              : "Add an OpenRouter API key in Models & accounts first."}
            onChange={add}
          />
        )}
    </div>
  );
}
