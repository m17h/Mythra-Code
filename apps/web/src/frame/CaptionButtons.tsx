// The caption buttons the app draws on Windows (layout.md › Platform): Minimize, Maximize or
// Restore, and Close, `--caption-w` each in the top-right `--caption-zone`, over everything else.
// They have a React root of their own beside the app's, so they keep working when the app's view
// is busy or broken. The shell's Snap Layouts target lies over Maximize and reports the pointer on
// it (`ShellWindowState`); in Windows 10 the page sees the pointer itself.
import { type MouseEvent, type ReactNode, useEffect, useRef } from "react";
import styles from "./CaptionButtons.module.css";
import {
  close,
  minimize,
  reportCaption,
  toggleMaximize,
  useWindowActive,
  useWindowState,
} from "./chrome.ts";

/** Windows' own glyphs: 10 px, a 1 px stroke, on whole pixels. */
const GLYPHS: Record<"minimize" | "maximize" | "restore" | "close", ReactNode> = {
  minimize: <path d="M3 8.5h10" />,
  maximize: <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />,
  restore: (
    <>
      <rect x="3.5" y="5.5" width="7" height="7" rx="1.5" />
      <path d="M5.5 5.5V5A1.5 1.5 0 0 1 7 3.5h4A1.5 1.5 0 0 1 12.5 5v4a1.5 1.5 0 0 1-1.5 1.5h-.5" />
    </>
  ),
  close: <path d="m3.5 3.5 9 9m0-9-9 9" />,
};

function Glyph({ name }: { name: keyof typeof GLYPHS }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      aria-hidden="true"
    >
      {GLYPHS[name]}
    </svg>
  );
}

/** A press on a caption button never takes the focus from where the user was typing. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

export function CaptionButtons() {
  const { maximized, maximizeHover, maximizePressed } = useWindowState();
  const active = useWindowActive();
  const max = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = max.current;
    return el ? reportCaption(el) : undefined;
  }, []);

  return (
    <div className={styles.caption} data-inactive={active ? undefined : ""}>
      <button
        type="button"
        tabIndex={-1}
        className={styles.button}
        aria-label="Minimize"
        onMouseDown={keepFocus}
        onClick={minimize}
      >
        <Glyph name="minimize" />
      </button>
      <button
        ref={max}
        type="button"
        tabIndex={-1}
        className={styles.button}
        aria-label={maximized ? "Restore" : "Maximize"}
        data-hover={maximizeHover ? "" : undefined}
        data-pressed={maximizePressed ? "" : undefined}
        onMouseDown={keepFocus}
        onClick={toggleMaximize}
      >
        <Glyph name={maximized ? "restore" : "maximize"} />
      </button>
      <button
        type="button"
        tabIndex={-1}
        className={`${styles.button} ${styles.close}`}
        aria-label="Close"
        onMouseDown={keepFocus}
        onClick={close}
      >
        <Glyph name="close" />
      </button>
    </div>
  );
}
