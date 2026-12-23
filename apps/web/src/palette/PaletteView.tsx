// The command palette (keyboard.md › Ctrl+K; primitives.md › Search field): one field over the
// threads, what was said in them, agents at work, actions, projects and Settings sections, each with the keys that do the
// same. It's modal: the app under it is inert and hears no keys, Tab stays in the field, Esc
// closes, and focus is back where it was before the chosen item runs.
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Kbd } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { IS_MAC, matches } from "../ui/keys.ts";
import type { FoundMessages } from "./messages.tsx";
import styles from "./Palette.module.css";
import { PaletteRow } from "./Row.tsx";
import { paletteSections } from "./sections.ts";
import type { PaletteCommand, PaletteItem } from "./types.ts";

/**
 * A held key never answers two requests: after Enter runs an item, its repeats are swallowed until
 * the key comes up, so they don't land in the composer the palette hands focus back to.
 */
function holdEnter() {
  const down = (e: globalThis.KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const done = () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("blur", done);
  };
  const up = (e: globalThis.KeyboardEvent) => {
    if (e.key === "Enter") done();
  };
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  window.addEventListener("blur", done);
}

export function PaletteView({
  open,
  state,
  appRoot,
  onClose,
  items,
  loading = false,
  error,
  messages = null,
  onQuery,
}: {
  /** False while it plays its exit. */
  open: boolean;
  state: "open" | "closed";
  /** The app under the palette: inert while the palette is open. */
  appRoot: RefObject<HTMLElement | null>;
  onClose: () => void;
  items: readonly PaletteItem[];
  /** The threads are still being read; `error` when reading them failed. */
  loading?: boolean;
  error?: string | undefined;
  /** What was found in the conversations for what `onQuery` heard; null while nothing is searched. */
  messages?: FoundMessages | null;
  onQuery?: (query: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string>();
  const noThreads = error
    ? `Couldn't load the threads: ${error}`
    : loading
      ? "Loading threads…"
      : undefined;
  const sections = useMemo(
    () => paletteSections(items, query, messages, noThreads),
    [items, query, messages, noThreads],
  );
  const rows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  const at = Math.max(
    0,
    rows.findIndex((r) => r.item.id === activeId),
  );
  const active = rows[at]?.item;

  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const fromKeys = useRef(false);
  const id = useId();
  const optionId = (i: number) => `${id}-option-${i}`;

  // While open: remember what had focus, make the app inert, take focus. `release` undoes it once,
  // before an item runs, so the item can move focus itself (a page's field, a layer).
  const opener = useRef<HTMLElement | null>(null);
  const held = useRef(false);
  const release = useCallback(() => {
    if (!held.current) return;
    held.current = false;
    if (appRoot.current) appRoot.current.inert = false;
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected && !back.closest("[inert]")) back.focus({ preventScroll: true });
  }, [appRoot]);

  useLayoutEffect(() => {
    if (!open) return;
    const was = document.activeElement;
    opener.current = was instanceof HTMLElement && was !== document.body ? was : null;
    held.current = true;
    if (appRoot.current) appRoot.current.inert = true;
    setQuery("");
    onQuery?.("");
    setActiveId(undefined);
    field.current?.focus({ preventScroll: true });
    return release;
  }, [open, appRoot, release, onQuery]);

  // A row moved to by the keys scrolls into view (the first one with its group's name); one under
  // the pointer stays where it is. The bottom edge fades while more rows wait below.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (fromKeys.current) {
      fromKeys.current = false;
      if (at === 0) el.scrollTop = 0;
      else document.getElementById(optionId(at))?.scrollIntoView({ block: "nearest" });
    }
    el.dataset.below = String(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  });

  const finish = (command?: PaletteCommand) => {
    release();
    onClose();
    command?.run();
  };

  const choose = (item: PaletteItem | undefined, second: boolean) => {
    const command = second ? item?.second : item?.primary;
    if (!command || command.disabled) return false;
    finish(command);
    return true;
  };

  const move = (by: number) => {
    if (!rows.length) return;
    fromKeys.current = true;
    setActiveId(rows[(at + by + rows.length) % rows.length]?.item.id);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Nothing behind the palette hears a key while it's open: the frame's keys, Run, the Inbox.
    e.stopPropagation();
    const key = e.nativeEvent;
    if (key.isComposing) return;
    if (e.key === "Escape" || matches(key, "Ctrl+K")) {
      e.preventDefault();
      finish();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    } else if (matches(key, "Enter") || matches(key, "Ctrl+Enter")) {
      e.preventDefault();
      if (!e.repeat && choose(active, matches(key, "Ctrl+Enter"))) holdEnter();
    } else if (e.key === "Tab") {
      e.preventDefault();
    } else if (/^F\d+$/.test(e.key) || matches(key, "Alt+←") || matches(key, "Alt+→")) {
      // With the frame's handlers shut out, F5 would reload the window and Alt+← leave the page.
      e.preventDefault();
    }
  };

  // Focus stays in the field whatever is clicked, so keys keep coming here.
  const keepFocus = (e: PointerEvent) => {
    if (e.target !== field.current) e.preventDefault();
  };

  const threadsShown = rows.some((r) => r.item.group === "Threads");
  let index = 0;
  return (
    <div className={styles.host} data-state={state}>
      <div className={styles.scrim} onPointerDown={() => finish()} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search and commands"
        data-palette=""
        className={styles.palette}
        onKeyDown={onKeyDown}
        onPointerDown={keepFocus}
      >
        <div className={styles.search}>
          <Icon name="search" size={16} />
          <input
            ref={field}
            className={styles.field}
            role="combobox"
            aria-label="Search threads, conversations and commands"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={active ? optionId(at) : undefined}
            placeholder="Search threads, conversations and commands"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              onQuery?.(e.target.value);
              setActiveId(undefined);
              fromKeys.current = true;
            }}
          />
        </div>
        <div
          ref={list}
          className={styles.list}
          onScroll={(e) => {
            const el = e.currentTarget;
            el.dataset.below = String(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
          }}
        >
          {noThreads && !threadsShown && !messages && (error || !query.trim()) && (
            <p className={styles.note}>{noThreads}</p>
          )}
          <div role="listbox" id={`${id}-list`} aria-label="Results">
            {sections.map((s) => (
              // biome-ignore lint/a11y/useSemanticElements: a group of options in a listbox, where a fieldset can't go
              <div
                key={s.group}
                role="group"
                className={styles.section}
                aria-labelledby={`${id}-${s.group}`}
                aria-describedby={s.note ? `${id}-${s.group}-note` : undefined}
              >
                <div id={`${id}-${s.group}`} className={styles.group}>
                  {s.group}
                </div>
                {s.rows.map(({ item, marks }) => {
                  const i = index++;
                  return (
                    <PaletteRow
                      key={item.id}
                      id={optionId(i)}
                      item={item}
                      marks={marks}
                      active={i === at}
                      onPoint={() => i !== at && setActiveId(item.id)}
                      onClick={(e) => choose(item, IS_MAC ? e.metaKey : e.ctrlKey)}
                    />
                  );
                })}
                {s.waiting && (
                  <div className={`${styles.more} ${styles.waiting}`} aria-hidden="true">
                    Searching…
                  </div>
                )}
                {s.more > 0 && (
                  <div className={styles.more} aria-hidden="true">
                    …and {s.more} more. Keep typing to narrow.
                  </div>
                )}
                {s.note && (
                  <div id={`${id}-${s.group}-note`} className={styles.more}>
                    {s.note}
                  </div>
                )}
              </div>
            ))}
          </div>
          {!rows.length && !messages && query.trim() && (
            <p className={styles.empty} role="status">
              Nothing matches “{query.trim()}”.
            </p>
          )}
          <div className={styles.fade} aria-hidden="true" />
        </div>
        <div className={styles.foot}>
          <span>
            <Kbd keys="↑" />
            <Kbd keys="↓" /> move
          </span>
          {active?.primary.disabled ? (
            <span>{active.primary.disabled}</span>
          ) : (
            active && (
              <span>
                <Kbd keys="Enter" /> {active.primary.label}
              </span>
            )
          )}
          {active?.second && !active.second.disabled && (
            <span>
              <Kbd keys="Ctrl+Enter" /> {active.second.label}
            </span>
          )}
          <span>
            <Kbd keys="Esc" /> close
          </span>
        </div>
      </div>
    </div>
  );
}
