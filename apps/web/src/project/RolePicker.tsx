// The model and effort a role uses by default (M3.18), from what the engine reports: ready
// providers, their models and efforts. Logos come from ProviderLogo, never from a model's name.
import { findModel, type ModelInfo, type RoleDefaults } from "@mythra/protocol";
import { effortLabel, effortsFor, type Provider } from "../composer/binding.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { ModelPopover } from "../model-picker/ModelPopover.tsx";
import { Icon } from "../ui/Icon.tsx";
import { parts } from "./parts.tsx";

export interface RoleChange {
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
}

export function RolePicker({
  label,
  value,
  own,
  providers,
  models,
  inheritLabel,
  onChange,
  disabled,
}: {
  label: string;
  /** The effective value (after presets, the project, and inheriting from Threads). */
  value: RoleDefaults;
  /** Whether this layer sets a provider or model of its own. */
  own: boolean;
  providers: readonly Provider[];
  models: ReadonlyMap<string, readonly ModelInfo[]>;
  /** "Same as Threads" for sub-agent roles; "Your default model" for Threads. */
  inheritLabel: string;
  onChange: (next: RoleChange) => void;
  disabled?: boolean | undefined;
}) {
  const provider = providers.find((p) => p.id === value.provider);
  const list = value.provider ? models.get(value.provider) : undefined;
  const model = findModel(list, value.model);
  const efforts = effortsFor(model, provider);
  const effort = value.effort && efforts.includes(value.effort) ? value.effort : undefined;
  const name = model?.label ?? value.model ?? inheritLabel;
  return (
    <ModelPopover
      label={`${label}: model and effort`}
      align="end"
      disabled={disabled}
      providers={providers}
      models={models}
      value={
        value.provider && value.model ? { provider: value.provider, model: value.model } : null
      }
      effort={value.effort}
      onEffort={(e) => onChange({ effort: e })}
      onPick={onChange}
      inherit={{
        label: inheritLabel,
        checked: !own,
        onPick: () => onChange({ provider: null, model: null, effort: null }),
      }}
      foot={providers.length ? undefined : "No provider is ready. Sign in under Settings."}
      opener={(props) => (
        <button
          {...props}
          className={parts.pick}
          aria-label={`${label}: ${name}${effort ? `, ${effortLabel(effort)} effort` : ""}`}
        >
          {value.provider && <ProviderLogo provider={{ id: value.provider as never }} />}
          <span className={parts.pickText}>{name}</span>
          {effort && <span className={parts.pickSub}>{effortLabel(effort)}</span>}
          <span className={parts.chev}>
            <Icon name="chevron-down" size={12} />
          </span>
        </button>
      )}
    />
  );
}
