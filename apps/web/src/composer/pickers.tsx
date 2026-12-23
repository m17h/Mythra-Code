// The composer's two chips (screens.md › Composer, primitives.md › Pickers): model and effort, and
// access. Built from what the engine reports: providers' capabilities, their models, the binding.
import { type AccessLevel, type BindingInput, findModel } from "@mythra/protocol";
import { useEffect } from "react";
import { ModelPopover } from "../model-picker/ModelPopover.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Picker, PickerFoot, PickerItem } from "../ui/Picker/index.ts";
import {
  ACCESS,
  accessChoices,
  accessSub,
  effortLabel,
  effortsFor,
  enforcementNote,
  isLevel,
  type Model,
  modeAtMost,
  type Provider,
} from "./binding.ts";
import styles from "./Composer.module.css";
import { keepModel, lastModel, modelName } from "./lastShown.ts";
import { ProviderLogo } from "./ProviderLogo.tsx";

export interface ModelValue {
  provider: string;
  model: string;
  effort: string | null;
}

/**
 * A chip whose value nobody has said yet, only on the very first start: it holds its place and says
 * nothing, so no stand-in words flash by.
 */
function UnknownChip({ label }: { label: string }) {
  return (
    <button type="button" className={styles.chip} data-unknown="" aria-label={label} disabled />
  );
}

export function ModelPicker({
  providers,
  models,
  value,
  onChange,
  subAgent,
  waiting,
  disabled,
}: {
  /** The providers whose models can be chosen here, in order. */
  providers: readonly Provider[];
  models: ReadonlyMap<string, readonly Model[]>;
  value: ModelValue;
  onChange: (next: Partial<BindingInput>) => void;
  subAgent?: boolean | undefined;
  /** No model yet only because the engine hasn't reported what's needed to know it. */
  waiting?: boolean | undefined;
  disabled?: string | undefined;
}) {
  const provider = providers.find((p) => p.id === value.provider);
  const list = models.get(value.provider);
  const model = findModel(list, value.model);
  const efforts = effortsFor(model, provider);
  const name = value.model ? modelName(models, value.provider, value.model) : "Model";
  // Which efforts it takes comes with the list; until then, the one it's set to stands.
  const effort =
    value.effort && (!list || efforts.includes(value.effort)) ? value.effort : undefined;
  const last = provider ? undefined : lastModel(value.provider, value.model);
  const label = model?.label;
  const logo = provider?.logo;
  useEffect(() => {
    if (label !== undefined)
      keepModel(value.provider, value.model, { name: label, ...(logo ? { logo } : {}) });
  }, [value.provider, value.model, label, logo]);
  if (name === undefined || (waiting && !value.model))
    return <UnknownChip label="Model: not known yet" />;
  return (
    <ModelPopover
      label="Model and effort"
      disabled={!!disabled}
      providers={providers}
      models={models}
      value={value}
      effort={value.effort}
      onEffort={(e) => onChange({ effort: e })}
      onPick={(pick) => onChange({ ...pick, provider: pick.provider as BindingInput["provider"] })}
      foot={subAgent ? "Applies to this sub-agent only." : undefined}
      opener={(props) => (
        <button
          {...props}
          className={styles.chip}
          aria-label={`Model: ${name}${effort ? `, ${effortLabel(effort)} effort` : ""}`}
          title={disabled}
        >
          <ProviderLogo provider={provider ?? last} />
          <span className={styles.chipText}>{name}</span>
          {effort && <span className={styles.chipSub}>{effortLabel(effort)}</span>}
          <span className={styles.chev}>
            <Icon name="chevron-down" size={12} />
          </span>
        </button>
      )}
    />
  );
}

export function AccessPicker({
  provider,
  permissionMode,
  waiting,
  lastLevel,
  onChange,
  parent,
  disabled,
}: {
  provider: Provider | undefined;
  permissionMode: string;
  /** The engine hasn't reported what the level's name is read from yet. */
  waiting?: boolean | undefined;
  /** The level to name while `waiting`: the thread's own, or what a new one last started with. */
  lastLevel?: string | undefined;
  onChange: (permissionMode: string) => void;
  /** In a sub-agent's thread: the agent it asks, and that agent's access. */
  parent?: { name: string; level: AccessLevel | undefined } | undefined;
  disabled?: string | undefined;
}) {
  const modes = provider?.capabilities.permissionModes;
  const choices = accessChoices(modes);
  const current = choices.find((c) => c.mode.id === permissionMode);
  const note = enforcementNote(modes);
  const level = current?.level ?? (waiting && isLevel(lastLevel) ? lastLevel : undefined);
  if (!level && waiting) return <UnknownChip label="Access: not known yet" />;
  const levelLabel = level ? ACCESS[level].label : "Unknown access";

  if (parent) {
    const same = parent.level ? modeAtMost(modes, parent.level) : undefined;
    const readOnly = modeAtMost(modes, "readOnly");
    const isReadOnly =
      level === "readOnly" && (current ? same?.id !== readOnly?.id : parent.level !== "readOnly");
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
              <Icon name="chevron-down" size={12} />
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
            <Icon name="chevron-down" size={12} />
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
