import { useNavigate, useParams } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { chatsProject, userProjects } from "../../data/chats.ts";
import { useProjects } from "../../data/hooks.ts";
import { Button } from "../../ui/Button.tsx";
import { CheckBox, type Checked } from "../../ui/Checkbox.tsx";
import { ListRow } from "../../ui/ListRow.tsx";
import { useToast } from "../../ui/Toast.tsx";
import { bumpThreads } from "../clock.ts";
import { fadeViewTo } from "../viewFade.ts";
import styles from "./cleanup.module.css";
import { RemoveDialog } from "./RemoveDialog.tsx";
import { groupChecked, useCleanup } from "./selection.tsx";
import { countText, type Removal, removedText } from "./text.ts";

/** Edit, at the end of the Projects label: selects projects, threads and chats to remove. */
export function EditButton() {
  const c = useCleanup();
  const button = useRef<HTMLButtonElement>(null);
  const edited = useRef(false);
  // Leaving edit mode takes the focused checkbox or Cancel away: focus comes back here.
  useEffect(() => {
    if (edited.current && !c.editing && document.activeElement === document.body)
      button.current?.focus({ preventScroll: true });
    edited.current = c.editing;
  }, [c.editing]);
  if (c.editing) return null;
  return (
    <button ref={button} type="button" className={styles.edit} onClick={c.start}>
      Edit
    </button>
  );
}

/** In edit mode, in place of the main nav: Select all, and Cancel (Esc) to leave. */
export function EditHeader() {
  const c = useCleanup();
  const { projects } = useProjects();
  const own = userProjects(projects).map((p) => p.id as string);
  const space = chatsProject(projects);
  const chats = space ? c.shown(space.id) : [];
  const all = groupChecked([...own, ...chats], (id) =>
    own.includes(id) ? c.picked.projects.has(id) : c.picked.threads.has(id),
  );
  return (
    <div className={styles.head}>
      <PickAll
        checked={all}
        label="Select all"
        disabled={own.length + chats.length === 0}
        onToggle={() => c.setAll(all !== true, own, chats)}
        autoFocus
      />
      <Button size="sm" variant="ghost" kbd="Esc" onClick={c.stop}>
        Cancel
      </Button>
    </div>
  );
}

/** A checkbox row of its own: Select all, or a section's (Chats) select all. */
export function PickAll({
  checked,
  label,
  onToggle,
  disabled,
  autoFocus,
  quiet,
}: {
  checked: Checked;
  label: ReactNode;
  onToggle: () => void;
  disabled?: boolean;
  autoFocus?: boolean;
  /** A section's label (Chats): its quiet size. */
  quiet?: boolean;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row-sized checkbox with a mixed state, like the list's rows
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      className={quiet ? `${styles.pickAll} ${styles.label}` : styles.pickAll}
      disabled={disabled}
      // biome-ignore lint/a11y/noAutofocus: entering edit mode moves focus to it, on purpose
      autoFocus={autoFocus}
      onClick={onToggle}
    >
      <CheckBox checked={checked} />
      <span>{label}</span>
    </button>
  );
}

/** A list row in edit mode: the whole row is the checkbox (Space or Enter toggles it). */
export function PickRow({
  checked,
  onToggle,
  glyph,
  title,
  meta,
  strong,
  stale,
}: {
  checked: Checked;
  onToggle: () => void;
  glyph: ReactNode;
  title: string;
  meta?: ReactNode;
  strong?: boolean;
  stale?: boolean;
}) {
  return (
    <ListRow
      data-row=""
      tabIndex={-1}
      role="checkbox"
      aria-checked={checked}
      tone={strong ? "strong" : "default"}
      stale={stale === true}
      className={styles.pickRow}
      glyph={
        <>
          <CheckBox checked={checked} />
          {glyph}
        </>
      }
      title={title}
      meta={meta}
      data-tip-overflow=""
      onClick={onToggle}
    />
  );
}

/** In edit mode, in place of the foot: what's selected, and Remove N (it asks first). */
export function RemoveBar() {
  const c = useCleanup();
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as { threadId?: string };
  const toast = useToast();
  const { projects } = useProjects();
  const [open, setOpen] = useState(false);
  const space = chatsProject(projects);
  const chats = space ? c.shown(space.id).filter((id) => c.picked.threads.has(id)).length : 0;
  const n = c.count.projects + c.count.threads;
  const what = countText([
    [c.count.projects, "project"],
    [c.count.threads - chats, "thread"],
    [chats, "chat"],
  ]);

  const done = (r: Removal, removed: ReadonlySet<string>) => {
    setOpen(false);
    bumpThreads();
    c.stop();
    if (params.threadId && removed.has(params.threadId))
      void fadeViewTo(() => navigate({ to: "/new" }));
    if (r.notRemoved.length === 0) toast({ text: `Removed ${removedText(r)}` });
  };
  return (
    <div className={styles.foot}>
      <p className={styles.count} aria-live="polite">
        {n === 0 ? "Select what to remove" : `${what} selected`}
      </p>
      <Button negative className={styles.remove} disabled={n === 0} onClick={() => setOpen(true)}>
        {n === 0 ? "Remove" : `Remove ${n}`}
      </Button>
      <RemoveDialog open={open} picked={c.picked} onClose={() => setOpen(false)} onDone={done} />
    </div>
  );
}
