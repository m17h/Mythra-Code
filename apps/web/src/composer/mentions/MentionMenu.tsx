// The `@` file picker over the composer (primitives.md › Menus, M3.29). Focus stays in the field, which
// points at the active row (`aria-activedescendant`); the mouse picks too.
import { useLayoutEffect, useRef } from "react";
import { Icon } from "../../ui/Icon.tsx";
import styles from "./Mentions.module.css";
import type { Mentions } from "./useMentions.ts";

export const optionId = (listId: string, i: number) => `${listId}-${i}`;

export function MentionMenu({ m }: { m: Mentions }) {
  const list = useRef<HTMLDivElement>(null);
  const { active, files } = m;
  useLayoutEffect(() => {
    if (files.length) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, files]);

  const note = m.error
    ? m.error
    : m.loading
      ? "Looking for files…"
      : !files.length
        ? m.query
          ? `No files match “${m.query}”`
          : "No files here"
        : m.truncated
          ? "A large folder: only part of it is searched."
          : undefined;

  return (
    <div className={styles.menu}>
      {files.length > 0 && (
        <div
          ref={list}
          id={m.listId}
          role="listbox"
          aria-label="Files"
          className={styles.list}
          // Its scrollbar too: a press anywhere in the list leaves the focus in the field.
          onMouseDown={(event) => event.preventDefault()}
        >
          {files.map((path, i) => {
            const cut = path.lastIndexOf("/");
            return (
              <div
                key={path}
                id={optionId(m.listId, i)}
                role="option"
                aria-selected={i === active}
                tabIndex={-1}
                className={styles.item}
                // Picked on press, which keeps the focus in the field: typing goes on after it.
                onMouseDown={(event) => {
                  event.preventDefault();
                  m.pick(path);
                }}
                onMouseMove={() => {
                  if (i !== active) m.setActive(i);
                }}
              >
                <Icon name="file" size={14} className={styles.icon} />
                <span className={styles.name}>{path.slice(cut + 1)}</span>
                {cut > 0 && <span className={styles.dir}>{path.slice(0, cut)}</span>}
              </div>
            );
          })}
        </div>
      )}
      {note && (
        <div className={styles.note} role="status">
          {note}
        </div>
      )}
    </div>
  );
}
