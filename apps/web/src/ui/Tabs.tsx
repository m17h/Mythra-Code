import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from "react";
import { Icon, type IconName } from "./Icon.tsx";
import styles from "./Tabs.module.css";

/**
 * Tabs that say what they are (rule 3): "Run pnpm dev", "Appearance", never "Tab 1".
 * Horizontal: the drawer's tabs. Vertical: a layer's section list, where the selection glides
 * between rows as one shared element (motion.md › Section change in a layer).
 * One Tab stop (roving focus); ←/→ or ↑/↓ move and select, Home/End jump.
 */
export interface TabItem {
  id: string;
  label: string;
  icon?: IconName | ReactNode;
}

export function Tabs({
  label,
  items,
  value,
  onChange,
  orientation = "horizontal",
  idPrefix,
}: {
  label: string;
  items: readonly TabItem[];
  value: string;
  onChange: (id: string) => void;
  orientation?: "horizontal" | "vertical";
  /** Tab ids are `${idPrefix}-tab-${id}`, panels `${idPrefix}-panel-${id}`. */
  idPrefix: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const vertical = orientation === "vertical";

  // The selection is one element that moves (transform only), never a fill that jumps.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the selection or the rows change
  useLayoutEffect(() => {
    const sel = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    const t = thumb.current;
    if (!sel || !t) return;
    const first = !t.style.transform;
    if (first) t.style.transition = "none"; // placed, not glided, when the list first draws
    t.style.height = `${sel.offsetHeight}px`;
    t.style.transform = `translateY(${sel.offsetTop}px)`;
    if (first) {
      t.getBoundingClientRect();
      t.style.transition = "";
    }
  }, [value, items]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = items.findIndex((i) => i.id === value);
    const next = vertical ? "ArrowDown" : "ArrowRight";
    const prev = vertical ? "ArrowUp" : "ArrowLeft";
    let to = -1;
    if (e.key === next) to = (at + 1) % items.length;
    else if (e.key === prev) to = (at - 1 + items.length) % items.length;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = items.length - 1;
    const item = items[to];
    if (!item) return;
    e.preventDefault();
    onChange(item.id);
    list.current
      ?.querySelector<HTMLElement>(`#${CSS.escape(`${idPrefix}-tab-${item.id}`)}`)
      ?.focus();
  };

  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      aria-orientation={orientation}
      className={vertical ? styles.vertical : styles.horizontal}
      onKeyDown={onKey}
    >
      {vertical && <span ref={thumb} className={styles.thumb} aria-hidden="true" />}
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${item.id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${item.id}`}
            tabIndex={selected ? 0 : -1}
            className={styles.tab}
            onClick={() => onChange(item.id)}
          >
            {typeof item.icon === "string" ? (
              <Icon name={item.icon as IconName} size={vertical ? 16 : 14} />
            ) : (
              item.icon
            )}
            <span className={styles.label}>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
