// The worktrees in Disk space (M4.6): the ones done with, picked already; the ones whose thread
// could still go on, only when the user picks them; and the ones that stay, with the engine's
// reason. One Tab stop with arrow keys, like every list.
import { bytesText } from "@mythra/protocol";
import { useRef } from "react";
import { useProjects } from "../data/hooks.ts";
import { useRovingRows } from "../frame/ProjectList.tsx";
import { Button } from "../ui/Button.tsx";
import { CheckBox, type Checked } from "../ui/Checkbox.tsx";
import { Spinner } from "../ui/Icon.tsx";
import styles from "./disk.module.css";
import { type Folder, type folderGroups, folderWords } from "./words.ts";

export function DiskFolders({
  groups,
  error,
  again,
  picked,
  pick,
  busy,
}: {
  /** Undefined while the engine checks what can go. */
  groups: ReturnType<typeof folderGroups> | undefined;
  error: string | undefined;
  again: () => void;
  picked: ReadonlySet<string>;
  pick: (checkoutIds: readonly string[], on: boolean) => void;
  /** A cleanup runs: the list waits for it. */
  busy: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const onKey = useRovingRows(box);
  const { projects } = useProjects();
  if (!groups) {
    return error ? (
      <p className={styles.error} role="alert">
        Couldn't check the worktrees. {error}{" "}
        <Button size="sm" onClick={again}>
          Try again
        </Button>
      </p>
    ) : (
      <p className={styles.loading} role="status">
        <Spinner /> Checking which worktrees can go…
      </p>
    );
  }
  const { done, open, stays } = groups;
  if (done.length + open.length + stays.length === 0) {
    return <p className={styles.empty}>Mythra has no worktrees on disk.</p>;
  }
  const words = (f: Folder) =>
    [projects.get(f.projectId)?.name, folderWords(f)].filter(Boolean).join(" · ");
  const row = (f: Folder) => (
    // biome-ignore lint/a11y/useSemanticElements: a row that is a checkbox, as in the sidebar's edit mode
    <button
      key={f.checkoutId}
      type="button"
      role="checkbox"
      aria-checked={picked.has(f.checkoutId)}
      data-row=""
      tabIndex={-1}
      disabled={busy}
      className={styles.folder}
      onClick={() => pick([f.checkoutId], !picked.has(f.checkoutId))}
    >
      <CheckBox checked={picked.has(f.checkoutId)} />
      <Facts folder={f} words={words(f)} />
    </button>
  );
  const head = (title: string, list: readonly Folder[]) => {
    const n = list.filter((f) => picked.has(f.checkoutId)).length;
    const checked: Checked = n === 0 ? false : n === list.length ? true : "mixed";
    return (
      // biome-ignore lint/a11y/useSemanticElements: a row that is a checkbox, as in the sidebar's edit mode
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        data-row=""
        tabIndex={-1}
        disabled={busy}
        className={styles.groupHead}
        onClick={() =>
          pick(
            list.map((f) => f.checkoutId),
            checked !== true,
          )
        }
      >
        <CheckBox checked={checked} />
        {title}
        <span className={styles.count}>{list.length}</span>
      </button>
    );
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the checkboxes inside
    <div ref={box} className={styles.folders} onKeyDown={onKey}>
      {done.length > 0 && (
        <section aria-label="Done with">
          {head("Done with", done)}
          {done.map(row)}
        </section>
      )}
      {open.length > 0 && (
        <section aria-label="Not finished">
          {head("Not finished", open)}
          <p className={styles.note}>
            Without its worktree a thread can still be read, but not continued or landed. Its
            commits stay on its branch.
          </p>
          {open.map(row)}
        </section>
      )}
      {stays.length > 0 && (
        <section aria-label="These stay">
          <h3 className={styles.staysHead}>
            These stay <span className={styles.count}>{stays.length}</span>
          </h3>
          <p className={styles.note}>
            Uncommitted changes are only there. To let them go, remove the thread, with Edit in the
            sidebar.
          </p>
          {stays.map((f) => (
            <div key={f.checkoutId} className={styles.stay}>
              <Facts folder={f} words={words(f)} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function Facts({ folder, words }: { folder: Folder; words: string }) {
  return (
    <>
      <span className={styles.facts}>
        <span className={styles.name}>{folder.title}</span>
        <span className={styles.quiet}>{words}</span>
      </span>
      <span className={styles.size}>
        {folder.bytes === null ? "not measured" : bytesText(folder.bytes)}
      </span>
    </>
  );
}
