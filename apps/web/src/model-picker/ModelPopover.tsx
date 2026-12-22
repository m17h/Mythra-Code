// The one model picker (decisions/0017): every place that picks a model gives it an opener, the
// providers and models offered there, and what to do with the pick. Below its two panes sit the
// effort of the current model, where the caller takes one, and a footnote.
import type { ReactNode } from "react";
import { effortLabel, effortsFor, type Model, type Provider } from "../composer/binding.ts";
import { type OpenerProps, Picker, PickerFoot, PickerSegmented } from "../ui/Picker/index.ts";
import { type ModelRef, useFavorites } from "./favorites.ts";
import styles from "./ModelPicker.module.css";
import { type Inherit, Panes } from "./Panes.tsx";

/** What a pick changes. `effort: null` when the model doesn't take the effort chosen before. */
export interface ModelPick {
  provider: Provider["id"];
  model: string;
  effort?: null;
}

export function ModelPopover({
  label,
  opener,
  align,
  disabled,
  providers,
  models,
  value,
  effort,
  onEffort,
  onPick,
  inherit,
  note,
  foot,
}: {
  /** Its accessible name, e.g. "Model and effort". */
  label: string;
  opener: (props: OpenerProps) => ReactNode;
  align?: "start" | "end" | undefined;
  disabled?: boolean | undefined;
  /** The providers whose models can be picked here, in order. */
  providers: readonly Provider[];
  models: ReadonlyMap<string, readonly Model[]>;
  value: ModelRef | null;
  effort?: string | null | undefined;
  /** Absent: no effort is chosen here. */
  onEffort?: ((effort: string) => void) | undefined;
  onPick: (pick: ModelPick) => void;
  inherit?: Inherit | undefined;
  note?: ((ref: ModelRef) => string | undefined) | undefined;
  foot?: ReactNode | undefined;
}) {
  const favorites = useFavorites();
  const provider = providers.find((p) => p.id === value?.provider);
  const model = models.get(value?.provider ?? "")?.find((m) => m.id === value?.model);
  const efforts = onEffort ? effortsFor(model, provider) : [];
  return (
    <Picker panel label={label} align={align} disabled={disabled} opener={opener}>
      <Panes
        providers={providers}
        models={models}
        value={value}
        favorites={favorites}
        inherit={inherit}
        note={note}
        onPick={(p, m) =>
          onPick({
            provider: p.id,
            model: m.id,
            ...(effort && !effortsFor(m, p).includes(effort) ? { effort: null } : {}),
          })
        }
      />
      {(efforts.length > 0 || foot) && (
        <div className={styles.foot}>
          {onEffort && efforts.length > 0 && (
            <>
              <div className={styles.title}>Effort</div>
              <PickerSegmented
                label="Effort"
                options={efforts.map((e) => ({ value: e, label: effortLabel(e) }))}
                value={effort && efforts.includes(effort) ? effort : undefined}
                onChange={onEffort}
              />
            </>
          )}
          {foot && <PickerFoot>{foot}</PickerFoot>}
        </div>
      )}
    </Picker>
  );
}
