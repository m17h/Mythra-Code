import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  type RefCallback,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon.tsx";
import { IS_MAC, keycaps } from "./keys.ts";
import styles from "./Menu.module.css";
import { usePresence } from "./presence.ts";

/**
 * Menus (primitives.md › Menus). The opener opens on click, Enter, Space or ↓; ↑/↓ move, Home/End
 * jump, a letter jumps to the next row starting with it; Enter or Space chooses; Esc or Tab closes
 * and focus returns to the opener. It grows from its anchor's corner and flips to stay on screen.
 */
export interface TriggerProps {
  ref: RefCallback<HTMLButtonElement>;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  "aria-controls": string | undefined;
}

const MenuContext = createContext<{ close: (refocus?: boolean) => void } | null>(null);
const ITEMS = '[role^="menuitem"]:not([aria-disabled="true"])';
const GAP = 4;
const EDGE = 8;

export function Menu({
  label,
  trigger,
  align = "start",
  wide,
  children,
}: {
  label: string;
  trigger: (props: TriggerProps) => ReactNode;
  align?: "start" | "end";
  wide?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { mounted, state } = usePresence(open);
  const opener = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) opener.current?.focus();
  }, []);

  // Place it at the opener's corner, flipped above when there's no room below.
  useLayoutEffect(() => {
    const el = menu.current;
    const a = opener.current?.getBoundingClientRect();
    if (!open || !el || !a) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const below = a.bottom + GAP + h <= window.innerHeight - EDGE || a.top - GAP - h < EDGE;
    const top = below ? a.bottom + GAP : a.top - GAP - h;
    const wanted = align === "end" ? a.right - w : a.left;
    const left = Math.min(Math.max(EDGE, wanted), window.innerWidth - EDGE - w);
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.transformOrigin = `${align === "end" ? "right" : "left"} ${below ? "top" : "bottom"}`;
    const first =
      el.querySelector<HTMLElement>(`${ITEMS}[aria-checked="true"]`) ??
      el.querySelector<HTMLElement>(ITEMS);
    // With nothing to choose, the menu itself takes focus, so Esc still closes it.
    (first ?? el).focus();
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !opener.current?.contains(t)) close(false);
    };
    const away = () => close(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [open, close]);

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => items[(i + items.length) % items.length]?.focus();
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape" || e.key === "Tab") close();
    else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      const order = [...items.slice(at + 1), ...items.slice(0, at + 1)];
      order.find((el) => el.textContent?.trim().toLowerCase().startsWith(k))?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      {trigger({
        ref: (el) => {
          opener.current = el;
        },
        onClick: () => (open ? close(false) : setOpen(true)),
        onKeyDown: (e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        },
        "aria-haspopup": "menu",
        "aria-expanded": open,
        "aria-controls": open ? id : undefined,
      })}
      {mounted &&
        createPortal(
          <MenuContext value={{ close }}>
            <div
              ref={menu}
              id={id}
              role="menu"
              aria-label={label}
              tabIndex={-1}
              data-state={state}
              className={wide ? `${styles.menu} ${styles.wide}` : styles.menu}
              onKeyDown={onMenuKey}
            >
              {children}
            </div>
          </MenuContext>,
          document.body,
        )}
    </>
  );
}

export function MenuItem({
  icon,
  hint,
  checked,
  negative,
  disabled,
  reason,
  sub,
  onSelect,
  children,
}: {
  icon?: IconName | ReactNode;
  /** A shortcut ("Ctrl+N") shown on the right as keycap text. */
  hint?: string;
  /** Radio rows: a tick on the right when chosen. */
  checked?: boolean;
  negative?: boolean;
  disabled?: boolean;
  /** Why it's disabled, as the row's tooltip. */
  reason?: string;
  sub?: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  const ctx = useContext(MenuContext);
  const radio = checked !== undefined;
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is menuitemradio whenever aria-checked is set
    <button
      type="button"
      role={radio ? "menuitemradio" : "menuitem"}
      aria-checked={radio ? checked : undefined}
      aria-disabled={disabled || undefined}
      data-tip={disabled ? reason : undefined}
      data-tip-disabled={disabled ? "" : undefined}
      tabIndex={-1}
      className={negative ? `${styles.item} ${styles.negative}` : styles.item}
      onClick={() => {
        if (disabled) return;
        ctx?.close();
        onSelect();
      }}
    >
      {typeof icon === "string" ? <Icon name={icon as IconName} size={14} /> : icon}
      <span className={styles.label}>
        {children}
        {sub && <span className={styles.sub}> {sub}</span>}
      </span>
      {hint && <span className={styles.hint}>{keycaps(hint).join(IS_MAC ? "" : "+")}</span>}
      {checked && <Icon name="check" size={14} className={styles.tick} />}
    </button>
  );
}

export function MenuSeparator() {
  // biome-ignore lint/a11y/useSemanticElements: an <hr> can't sit in a menu's flex column without resets
  return <div role="separator" className={styles.separator} />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className={styles.section}>{children}</div>;
}

/** Says what the choice means, under the rows. */
export function MenuFootnote({ children }: { children: ReactNode }) {
  return <div className={styles.foot}>{children}</div>;
}
