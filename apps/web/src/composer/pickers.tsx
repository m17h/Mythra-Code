// The composer's two chips (screens.md › Composer, primitives.md › Pickers): model and effort, and
// access. Built from what the engine reports: providers' capabilities, their models, the binding.
import type { AccessLevel, BindingInput } from "@mythra/protocol";
import { useState } from "react";
import {
  Picker,
  PickerFoot,
  PickerItem,
  PickerSearch,
  PickerSection,
  PickerSegmented,
  PickerSeparator,
} from "../ui/Picker/index.ts";
import {
  ACCESS,
  accessChoices,
  accessSub,
  accountLabel,
  agentName,
  effortLabel,
  effortsFor,
  enforcementNote,
  type Model,
  modeAtMost,
  type Provider,
  unavailable,
} from "./binding.ts";
import styles from "./Composer.module.css";
import { Icon } from "./icons.tsx";
import { SEARCH_FROM, searchModels } from "./modelSearch.ts";
import { ProviderLogo, providerName } from "./ProviderLogo.tsx";

export interface ModelValue {
  provider: string;
  model: string;
  effort: string | null;
}

export function ModelPicker({
  providers,
  models,
  value,
  onChange,
  subAgent,
  disabled,
}: {
  /** The providers whose models can be chosen here, in order. */
  providers: readonly Provider[];
  models: ReadonlyMap<string, readonly Model[]>;
  value: ModelValue;
  onChange: (next: Partial<BindingInput>) => void;
  subAgent?: boolean | undefined;
  disabled?: string | undefined;
}) {
  const provider = providers.find((p) => p.id === value.provider);
  const list = models.get(value.provider);
  const model = list?.find((m) => m.id === value.model);
  const efforts = effortsFor(model, provider);
  const name = agentName(list, value.model);
  const effort = value.effort && efforts.includes(value.effort) ? value.effort : undefined;
  // One search for every provider whose list is long (OpenRouter's has hundreds).
  const [query, setQuery] = useState("");
  return (
    <Picker
      label="Model and effort"
      disabled={!!disabled}
      opener={(props) => (
        <button
          {...props}
          className={styles.chip}
          aria-label={`Model: ${name}${effort ? `, ${effortLabel(effort)} effort` : ""}`}
          title={disabled}
        >
          <ProviderLogo provider={provider} />
          <span className={styles.chipText}>{name}</span>
          {effort && <span className={styles.chipSub}>{effortLabel(effort)}</span>}
          <span className={styles.chev}>
            <Icon name="chevron" size={12} />
          </span>
        </button>
      )}
    >
      {providers.map((p) => {
        const why = unavailable(p);
        const options = models.get(p.id) ?? [];
        const long = !why && options.length > SEARCH_FROM;
        const mine = p.id === value.provider ? value.model : undefined;
        const { shown, matches } = long
          ? searchModels(options, query, mine)
          : { shown: options, matches: options.length };
        return (
          <PickerSection key={p.id} label={`${providerName(p)} · ${accountLabel(p)}`}>
            {long && (
              <PickerSearch
                label={`Search ${options.length} models`}
                value={query}
                onChange={setQuery}
              />
            )}
            {shown.map((m) => (
              <PickerItem
                key={m.id}
                checked={p.id === value.provider && m.id === value.model}
                disabled={!!why}
                reason={why}
                icon={<ProviderLogo provider={p} />}
                sub={p.auth.billing === "apiKey" ? "API key" : undefined}
                onSelect={() => {
                  const next = effortsFor(m, p);
                  onChange({
                    provider: p.id as BindingInput["provider"],
                    model: m.id,
                    ...(value.effort && !next.includes(value.effort) ? { effort: null } : {}),
                  });
                }}
              >
                {m.label}
              </PickerItem>
            ))}
            {long && matches > shown.length && (
              <PickerFoot>
                Showing {shown.length} of {matches}. Type to narrow the list.
              </PickerFoot>
            )}
            {long && matches === 0 && <PickerFoot>No model matches “{query.trim()}”.</PickerFoot>}
            {!options.length && <PickerFoot>{why ?? "Loading models…"}</PickerFoot>}
          </PickerSection>
        );
      })}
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
      <PickerFoot>
        {subAgent
          ? "Applies to this sub-agent only."
          : efforts.some((e) => e.toLowerCase() === "max")
            ? "Higher effort thinks longer before it acts. Max is slower and uses more of your plan."
            : "Higher effort thinks longer before it acts."}
      </PickerFoot>
    </Picker>
  );
}

export function AccessPicker({
  provider,
  permissionMode,
  onChange,
  parent,
  disabled,
}: {
  provider: Provider | undefined;
  permissionMode: string;
  onChange: (permissionMode: string) => void;
  /** In a sub-agent's thread: the agent it asks, and that agent's access. */
  parent?: { name: string; level: AccessLevel | undefined } | undefined;
  disabled?: string | undefined;
}) {
  const modes = provider?.capabilities.permissionModes;
  const choices = accessChoices(modes);
  const current = choices.find((c) => c.mode.id === permissionMode);
  const note = enforcementNote(modes);
  const levelLabel = current ? ACCESS[current.level].label : "Unknown access";

  if (parent) {
    const same = parent.level ? modeAtMost(modes, parent.level) : undefined;
    const readOnly = modeAtMost(modes, "readOnly");
    const isReadOnly = current?.level === "readOnly" && same?.id !== readOnly?.id;
    return (
      <Picker
        label="Access"
        disabled={!!disabled}
        opener={(props) => (
          <button
            {...props}
            className={styles.chip}
            aria-label={`Access: asks ${parent.name}, ${levelLabel}`}
            title={disabled}
          >
            <Icon name="shield" size={14} />
            <span className={styles.chipText}>
              {isReadOnly ? "Read only" : `Asks ${parent.name}`}
            </span>
            <span className={styles.chev}>
              <Icon name="chevron" size={12} />
            </span>
          </button>
        )}
      >
        <PickerItem
          checked={!isReadOnly}
          disabled={!same}
          reason="This model has no access level at or below its thread's"
          sub={parent.level ? ACCESS[parent.level].label : undefined}
          onSelect={() => same && onChange(same.id)}
        >
          Same as {parent.name}
        </PickerItem>
        <PickerItem
          checked={isReadOnly}
          disabled={!readOnly}
          reason="This model has no read-only mode"
          onSelect={() => readOnly && onChange(readOnly.id)}
        >
          Read only
        </PickerItem>
        <PickerFoot>
          Its requests and questions go to {parent.name}, never to you. A sub-agent never gets more
          access than its thread.
        </PickerFoot>
      </Picker>
    );
  }

  return (
    <Picker
      label="Access"
      disabled={!!disabled}
      opener={(props) => (
        <button
          {...props}
          className={styles.chip}
          aria-label={`Access: ${levelLabel}`}
          title={disabled}
        >
          <Icon name="shield" size={14} />
          <span className={styles.chipText}>{levelLabel}</span>
          <span className={styles.chev}>
            <Icon name="chevron" size={12} />
          </span>
        </button>
      )}
    >
      {choices.map((c) => (
        <PickerItem
          key={c.level}
          checked={c.mode.id === permissionMode}
          sub={accessSub(c.mode)}
          onSelect={() => onChange(c.mode.id)}
        >
          {ACCESS[c.level].label}
        </PickerItem>
      ))}
      {!choices.length && <PickerFoot>This provider reports no access levels.</PickerFoot>}
      {note && <PickerFoot>{note}</PickerFoot>}
      <PickerFoot>Applies to this thread and the agents it starts.</PickerFoot>
    </Picker>
  );
}
