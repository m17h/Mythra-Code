// A command shown in mono with Edit, and its inline form. Saving is one command, once.
import { type FormEvent, type ReactNode, useState } from "react";
import { Button } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { parts, Row } from "./parts.tsx";

export interface CommandField {
  key: string;
  label: string;
  value: string | null | undefined;
  placeholder: string;
  hint?: string;
}

export function EditableCommand({
  title,
  empty,
  fields,
  extra,
  onSave,
  disabled,
  setLabel = "Set",
}: {
  /** The button's word when there's nothing yet ("Set", "Add"). */
  setLabel?: string;
  title: ReactNode;
  /** Shown when the first field has no value. */
  empty: string;
  fields: readonly CommandField[];
  extra?: ReactNode;
  /** Resolves true when saved. Empty fields come through as null. */
  onSave: (values: Record<string, string | null>) => Promise<boolean>;
  disabled?: boolean | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const first = fields[0];
  const start = () => {
    setValues(Object.fromEntries(fields.map((f) => [f.key, f.value ?? ""])));
    setEditing(true);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const out = Object.fromEntries(
      fields.map((f) => [f.key, values[f.key]?.trim() ? (values[f.key] ?? "").trim() : null]),
    );
    const ok = await onSave(out);
    setBusy(false);
    if (ok) setEditing(false);
  };
  if (!editing) {
    const rest = fields.slice(1).filter((f) => f.value);
    return (
      <Row
        title={title}
        desc={
          <>
            {first?.value ? <span className={parts.mono}>{first.value}</span> : empty}
            {rest.map((f) => (
              <span key={f.key}>
                {" · "}
                {f.label}: <span className={parts.mono}>{f.value}</span>
              </span>
            ))}
          </>
        }
      >
        {extra}
        <Button size="sm" variant="ghost" disabled={disabled} onClick={start}>
          {first?.value ? "Edit" : setLabel}
        </Button>
      </Row>
    );
  }
  return (
    <Row title={title} col>
      <form onSubmit={submit} className={parts.fieldsForm}>
        {fields.map((f, i) => (
          <TextField
            key={f.key}
            autoFocus={i === 0}
            label={f.label}
            placeholder={f.placeholder}
            hint={f.hint}
            value={values[f.key] ?? ""}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
          />
        ))}
        <span className={parts.formActions}>
          <Button size="sm" variant="key" type="submit" busy={busy}>
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </span>
      </form>
    </Row>
  );
}
