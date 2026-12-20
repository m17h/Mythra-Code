// The model and effort a role uses by default (M3.18), from what the engine reports: ready
// providers, their models and efforts. Logos come from ProviderLogo, never from a model's name.
import type { ModelInfo, RoleDefaults } from "@mythra/protocol";
import { accountLabel, effortLabel, effortsFor, type Provider } from "../composer/binding.ts";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { Icon } from "../ui/Icon.tsx";
import {
  Picker,
  PickerFoot,
  PickerItem,
  PickerSection,
  PickerSegmented,
  PickerSeparator,
} from "../ui/Picker/index.ts";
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
  /** "Same as Threads" for sub-agent roles; "Provider default" for Threads. */
  inheritLabel: string;
  onChange: (next: RoleChange) => void;
  disabled?: boolean | undefined;
}) {
  const provider = providers.find((p) => p.id === value.provider);
  const list = value.provider ? models.get(value.provider) : undefined;
  const model = list?.find((m) => m.id === value.model);
  const efforts = effortsFor(model, provider);
  const effort = value.effort && efforts.includes(value.effort) ? value.effort : undefined;
  const name = model?.label ?? value.model ?? inheritLabel;
  return (
    <Picker
      label={`${label}: model and effort`}
      align="end"
      disabled={disabled}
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
    >
      <PickerItem
        checked={!own}
        onSelect={() => onChange({ provider: null, model: null, effort: null })}
      >
        {inheritLabel}
      </PickerItem>
      {providers.map((p) => {
        const options = models.get(p.id) ?? [];
        return (
          <PickerSection key={p.id} label={`${providerName(p)} · ${accountLabel(p)}`}>
            {options.map((m) => (
              <PickerItem
                key={m.id}
                checked={own && p.id === value.provider && m.id === value.model}
                icon={<ProviderLogo provider={p} />}
                sub={p.auth.billing === "apiKey" ? "API key" : undefined}
                onSelect={() => {
                  const next = effortsFor(m, p);
                  onChange({
                    provider: p.id,
                    model: m.id,
                    ...(value.effort && !next.includes(value.effort) ? { effort: null } : {}),
                  });
                }}
              >
                {m.label}
              </PickerItem>
            ))}
            {!options.length && <PickerFoot>Loading models…</PickerFoot>}
          </PickerSection>
        );
      })}
      {!providers.length && <PickerFoot>No provider is ready. Sign in under Settings.</PickerFoot>}
      {efforts.length > 0 && (
        <>
          <PickerSeparator />
          <PickerSection label="Effort">
            <PickerSegmented
              label="Effort"
              options={efforts.map((e) => ({ value: e, label: effortLabel(e) }))}
              value={effort}
              onChange={(e) => onChange({ effort: e })}
            />
          </PickerSection>
        </>
      )}
    </Picker>
  );
}
