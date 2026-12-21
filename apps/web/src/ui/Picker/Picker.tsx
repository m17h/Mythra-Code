// A chip or button that opens a menu of choices (primitives.md › Menus, Pickers). The current value
// is checked and takes focus when the menu opens. Keys: Enter, Space or ↓ on the opener open it;
// ↑/↓ move, Home/End jump, a letter jumps to the next row starting with it (or, in a menu with a
// search field, starts a search there), Enter or Space choose, ←/→ move within an inline segmented
// row, Esc or Tab close and focus returns to the opener. A menu taller than the room it has scrolls.
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { timing } from "../../theme/tokens.ts";
import styles from "./Picker.module.css";

export interface OpenerProps {
  ref: RefObject<HTMLButtonElement | null>;
  type: "button";
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  "aria-controls"?: string | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

interface PickerContextValue {
  close: (returnFocus?: boolean) => void;
}
const PickerContext = createContext<PickerContextValue>({ close: () => {} });

const STOP = "[data-pick-stop]";

function stops(menu: HTMLElement | null): HTMLElement[] {
  return menu ? [...menu.querySelectorAll<HTMLElement>(STOP)] : [];
}

export function Picker({
  label,
  opener,
  children,
  disabled,
  align = "start",
}: {
  /** The menu's accessible name, e.g. "Model and effort". */
  label: string;
  opener: (props: OpenerProps) => ReactNode;
  children: ReactNode;
  disabled?: boolean | undefined;
  align?: "start" | "end" | undefined;
}) {
  const id = useId();
  const openerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"closed" | "open" | "closing">("closed");
  const [place, setPlace] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    maxHeight: number;
    origin: string;
  }>();

  const close = useCallback((returnFocus = true) => {
    setPhase((p) => (p === "open" ? "closing" : p));
    if (returnFocus) openerRef.current?.focus();
  }, []);

  // Exits are faster than arrivals and never block: the menu fades, then unmounts.
  useEffect(() => {
    if (phase !== "closing") return;
    const menu = menuRef.current;
    if (!menu || typeof menu.animate !== "function") {
      setPhase("closed");
      return;
    }
    const animation = menu.animate([{ opacity: 1 }, { opacity: 0 }], {
      ...timing("dur-exit", "ease-out"),
      easing: "linear",
    });
    let live = true;
    animation.finished.then(
      () => live && setPhase((p) => (p === "closing" ? "closed" : p)),
      () => {},
    );
    return () => {
      live = false;
      animation.cancel();
    };
  }, [phase]);

  // Anchor to the opener's corner; open upward when there's no room below (the composer sits low).
  // An upward menu is held by its bottom edge, so a list that shrinks (a search) stays on its chip.
  useLayoutEffect(() => {
    if (phase !== "open") return;
    const anchor = openerRef.current?.getBoundingClientRect();
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    const { offsetWidth: w, offsetHeight: h } = menu;
    const gap = 4;
    const below = window.innerHeight - anchor.bottom - gap;
    const above = anchor.top - gap;
    const up = below < h && above > below;
    const rawLeft = align === "end" ? anchor.right - w : anchor.left;
    const left = Math.max(gap, Math.min(rawLeft, window.innerWidth - w - gap));
    setPlace({
      ...(up ? { bottom: window.innerHeight - above } : { top: anchor.bottom + gap }),
      left,
      maxHeight: (up ? above : below) - gap,
      origin: `${up ? "bottom" : "top"} ${align === "end" ? "right" : "left"}`,
    });
    const list = stops(menu);
    (list.find((el) => el.getAttribute("aria-checked") === "true") ?? list[0])?.focus();
  }, [phase, align]);

  useEffect(() => {
    if (phase !== "open") return;
    function outside(event: PointerEvent) {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || openerRef.current?.contains(target)) return;
      close(false);
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [phase, close]);

  function toggle() {
    if (disabled) return;
    if (phase === "open") close();
    else {
      setPlace(undefined);
      setPhase("open");
    }
  }

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    const list = stops(menuRef.current);
    const at = list.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => list[(i + list.length) % list.length]?.focus();
    // In the search field, keys edit the search; only ↑/↓, Esc and Tab leave it.
    const typing = event.target instanceof HTMLInputElement;
    if (typing && (event.key === "Home" || event.key === "End")) return;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        return focus(at + 1);
      case "ArrowUp":
        event.preventDefault();
        return focus(at < 0 ? -1 : at - 1);
      case "Home":
        event.preventDefault();
        return focus(0);
      case "End":
        event.preventDefault();
        return focus(-1);
      case "Escape":
      case "Tab":
        event.preventDefault();
        event.stopPropagation();
        return close();
    }
    if (typing) return;
    if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey) {
      // A menu with a search field searches instead: the letter lands there.
      const search = menuRef.current?.querySelector<HTMLInputElement>("[data-pick-search]");
      if (search) return search.focus();
      const letter = event.key.toLowerCase();
      for (let step = 1; step <= list.length; step++) {
        const el = list[(at + step) % list.length];
        const text = el?.dataset.pickText ?? el?.textContent ?? "";
        if (text.trim().toLowerCase().startsWith(letter)) {
          event.preventDefault();
          el?.focus();
          return;
        }
      }
    }
  }

  const open = phase === "open";
  return (
    <PickerContext value={{ close }}>
      {opener({
        ref: openerRef,
        type: "button",
        "aria-haspopup": "menu",
        "aria-expanded": open,
        ...(open ? { "aria-controls": id } : {}),
        ...(disabled ? { disabled } : {}),
        onClick: toggle,
        onKeyDown: (event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            toggle();
          }
        },
      })}
      {phase !== "closed" && (
        <div
          ref={menuRef}
          id={id}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          className={styles.menu}
          data-phase={phase}
          style={
            place
              ? {
                  top: place.top,
                  bottom: place.bottom,
                  left: place.left,
                  maxHeight: place.maxHeight,
                  transformOrigin: place.origin,
                }
              : { visibility: "hidden" }
          }
          onKeyDown={onMenuKey}
        >
          {children}
        </div>
      )}
    </PickerContext>
  );
}

export function PickerItem({
  checked,
  disabled,
  reason,
  icon,
  sub,
  onSelect,
  children,
}: {
  checked: boolean;
  disabled?: boolean | undefined;
  /** Why it's disabled, shown in its tooltip. */
  reason?: string | undefined;
  icon?: ReactNode | undefined;
  sub?: ReactNode | undefined;
  onSelect: () => void;
  children: ReactNode;
}) {
  const { close } = useContext(PickerContext);
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      title={disabled ? reason : undefined}
      tabIndex={-1}
      data-pick-stop=""
      className={styles.item}
      onClick={() => {
        if (disabled) return;
        if (!checked) onSelect();
        close();
      }}
    >
      {icon && <span className={styles.icon}>{icon}</span>}
      <span className={styles.label}>{children}</span>
      {sub && <span className={styles.sub}>{sub}</span>}
      {checked && <Tick />}
    </button>
  );
}

export function PickerSection({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of items inside role="menu" (ARIA menu pattern)
    <div role="group" aria-labelledby={id}>
      <div id={id} className={styles.section}>
        {label}
      </div>
      {children}
    </div>
  );
}

/** A row of choices inside the menu (effort): one click, not a second menu. */
export function PickerSegmented<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | undefined;
  onChange: (value: T) => void;
  disabled?: boolean | undefined;
}) {
  const { close } = useContext(PickerContext);
  const stop = options.some((o) => o.value === value) ? value : options[0]?.value;
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const at = options.findIndex((o) => o.value === value);
    const next =
      options[(at + (event.key === "ArrowRight" ? 1 : -1) + options.length) % options.length];
    if (!next || disabled) return;
    onChange(next.value);
    const row = event.currentTarget;
    requestAnimationFrame(() =>
      row.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)?.focus(),
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: an inline radio row inside role="menu" (ARIA menu pattern)
    <div role="group" aria-label={label} className={styles.seg} onKeyDown={onKey}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="menuitemradio"
          aria-checked={o.value === value}
          aria-disabled={disabled || undefined}
          tabIndex={-1}
          data-value={o.value}
          data-pick-stop={o.value === stop ? "" : undefined}
          data-pick-text={label}
          onClick={() => {
            if (disabled) return;
            if (o.value !== value) onChange(o.value);
            close();
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function PickerFoot({ children }: { children: ReactNode }) {
  return <div className={styles.foot}>{children}</div>;
}

export function PickerSeparator() {
  return <hr className={styles.sep} />;
}

function Tick() {
  return (
    <svg className={styles.tick} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.5 8.5l3 3 6-7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
