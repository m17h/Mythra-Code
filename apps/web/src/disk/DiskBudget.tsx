// The disk budget in Disk space (M4.6): one row, off by default, edited in place like a spending
// limit. Nothing is ever removed because of it; it only makes Mythra say so before it starts more.
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useEngineSettings, useSettingsWrite } from "../settings/data.ts";
import { Button } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import styles from "./disk.module.css";
import { budgetInput, parseBudget } from "./words.ts";

/** A budget being saved; `bytes` null turns it off. */
interface Next {
  bytes: number | null;
}

export function DiskBudget() {
  const { settings } = useEngineSettings();
  const w = useSettingsWrite<Next>(settings);
  const { bytes } = w.shown({ bytes: settings?.worktrees.diskBudgetBytes ?? null });
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const editing = draft !== null;
  const edited = useRef(false);
  // The field took focus; the button that opened it has it again once it closes.
  useEffect(() => {
    if (!editing && edited.current) opener.current?.focus();
    edited.current = editing;
  }, [editing]);

  const save = async (next: number | null) => {
    if (await w.write({ bytes: next }, { worktrees: { diskBudgetBytes: next } })) setDraft(null);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseBudget(draft ?? "");
    if ("error" in parsed) setInvalid(parsed.error);
    else void save(parsed.bytes);
  };
  // Esc leaves the field first, and closes the dialog only from outside it.
  const leave = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    setDraft(null);
  };
  const edit = () => {
    setInvalid(undefined);
    setDraft(bytes === null ? "" : budgetInput(bytes));
  };

  return (
    <section className={styles.budget} aria-label="Disk budget">
      {draft === null ? (
        <div className={styles.budgetRow}>
          <div className={styles.budgetMain}>
            <span className={styles.name}>Disk budget</span>
            <span className={styles.quiet}>
              {bytes === null
                ? "Off. Set one, and Mythra asks before it starts work that would go over it."
                : "Mythra asks before it starts work that would go over it."}
            </span>
          </div>
          {bytes !== null && <span className={styles.amount}>{budgetInput(bytes)} GB</span>}
          {bytes !== null && (
            <Button size="sm" variant="ghost" disabled={w.disabled} onClick={() => void save(null)}>
              Turn off
            </Button>
          )}
          <Button ref={opener} size="sm" disabled={w.disabled} onClick={edit}>
            {bytes === null ? "Set budget" : "Change"}
          </Button>
        </div>
      ) : (
        <form className={styles.editor} onSubmit={submit} onKeyDown={leave}>
          <TextField
            label="Disk budget in gigabytes"
            inputMode="decimal"
            value={draft}
            autoFocus
            onChange={(e) => {
              setDraft(e.target.value);
              setInvalid(undefined);
            }}
            error={invalid}
            hint="For every project together. Nothing is removed to keep to it."
          />
          <div className={styles.editorActions}>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button size="sm" type="submit" variant="key" disabled={w.disabled}>
              Save budget
            </Button>
          </div>
        </form>
      )}
      {w.error && (
        <p className={styles.error} role="alert">
          Not saved. {w.error}
        </p>
      )}
    </section>
  );
}
