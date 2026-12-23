// A chip or button that opens a menu of choices (primitives.md › Menus, Pickers). The current value
// is checked and takes focus when the menu opens. Keys: Enter, Space or ↓ on the opener open it;
// ↑/↓ move, Home/End jump, a letter jumps to the next row starting with it, Enter or Space choose,
// ←/→ move within an inline segmented row, Esc or Tab close and focus returns to the opener. A menu
// taller than the room it has scrolls.
// A `panel` (the model picker) is a dialog instead: its content lays itself out and handles its own
// keys, focus starts on `data-autofocus`, Tab stays inside, and Esc closes.
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { timing } from "../../theme/tokens.ts";
import { PickerContext } from "./context.ts";
import styles from "./Picker.module.css";

export interface OpenerProps {
  ref: RefObject<HTMLButtonElement | null>;
  type: "button";
  "aria-haspopup": "menu" | "dialog";
  "aria-expanded": boolean;
  "aria-controls"?: string | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

const STOP = "[data-pick-stop]";
const TABBABLE = 'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled)';

function stops(menu: HTMLElement | null): HTMLElement[] {
  return menu ? [...menu.querySelectorAll<HTMLElement>(STOP)] : [];
}

export function Picker({
  label,
  opener,
  children,
  disabled,
  align = "start",
  panel = false,
}: {
  /** The menu's accessible name, e.g. "Model and effort". */
  label: string;
  opener: (props: OpenerProps) => ReactNode;
  children: ReactNode;
  disabled?: boolean | undefined;
  align?: "start" | "end" | undefined;
  /** A dialog whose content has its own layout and keys, instead of a menu of rows. */
  panel?: boolean | undefined;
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

  // In a dialog the menu is drawn beside the dialog's box, not in it: the box is what fixed positions
  // count from there, and it clips. A composer's is drawn beside the composer, for the same reason:
  // it moves when a notice comes or goes (frame/composerGlide.ts).
  const [layer, setLayer] = useState<Element | null>(null);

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
  // An upward menu is held by its bottom edge, so it stays on its chip.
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
  }, [phase, align]);

  // Once it's placed: until then it's hidden, and a hidden element can't take focus.
  const placed = phase === "open" && place !== undefined;
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!placed || !menu) return;
    const list = stops(menu);
    const first = panel
      ? menu.querySelector<HTMLElement>("[data-autofocus]")
      : (list.find((el) => el.getAttribute("aria-checked") === "true") ?? list[0]);
    first?.focus();
  }, [placed, panel]);

  useEffect(() => {
    if (phase !== "open") return;
    function outside(event: PointerEvent) {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || openerRef.current?.contains(target)) return;
      close(false);
    }
    // Placed once, from where its opener was: a resized window moves the opener.
    const away = () => close(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", away);
    };
  }, [phase, close]);

  function toggle() {
    if (disabled) return;
    if (phase === "open") close();
    else {
      setPlace(undefined);
      const opener = openerRef.current;
      setLayer(
        opener?.closest('[aria-modal="true"]')?.parentElement ??
          opener?.closest("[data-composer-room]") ??
          null,
      );
      setPhase("open");
    }
  }

  function onPanelKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" && event.key !== "Tab") return;
    // Handled here, so a dialog around the picker neither closes nor moves focus itself.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return close();
    const list = [...(menuRef.current?.querySelectorAll<HTMLElement>(TABBABLE) ?? [])];
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (at < 0 ? -1 : at - 1) : at + 1;
    list.at(next % list.length)?.focus();
  }

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    const list = stops(menuRef.current);
    const at = list.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => list[(i + list.length) % list.length]?.focus();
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
    if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey) {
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
  const menu = phase !== "closed" && (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useAriaPropsSupportedByRole: the role is menu or dialog
    <div
      ref={menuRef}
      id={id}
      role={panel ? "dialog" : "menu"}
      aria-label={label}
      tabIndex={-1}
      className={panel ? `${styles.menu} ${styles.panel}` : styles.menu}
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
      onKeyDown={panel ? onPanelKey : onMenuKey}
    >
      {children}
    </div>
  );
  return (
    <PickerContext value={{ close, panel, inDialog: layer !== null }}>
      {opener({
        ref: openerRef,
        type: "button",
        "aria-haspopup": panel ? "dialog" : "menu",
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
      {menu && layer ? createPortal(menu, layer) : menu}
    </PickerContext>
  );
}
