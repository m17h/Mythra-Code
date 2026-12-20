import { useEffect, useLayoutEffect, useRef } from "react";
import { useClient } from "../data/hooks.ts";
import styles from "./Drawer.module.css";
import type { Terminal } from "./data.ts";
import { hostFor, rethemeAll } from "./terminals.ts";

/**
 * A terminal tab's body: the thread's shell in its checkout (xterm on the engine's node-pty). The
 * xterm lives in terminals.ts and is only moved in here, so hiding the drawer or switching threads
 * keeps its screen, scrollback and cursor. It fits the panel on every resize and follows the theme.
 */
export function TerminalPanel({ terminal, focus }: { terminal: Terminal; focus: boolean }) {
  const client = useClient();
  const box = useRef<HTMLDivElement>(null);
  const host = hostFor(client, {
    id: terminal.id,
    outputId: terminal.outputId,
    cwd: terminal.cwd,
  });

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    host.attach(el);
    const ro = new ResizeObserver(() => host.fit());
    ro.observe(el);
    return () => ro.disconnect();
  }, [host]);

  useEffect(() => {
    if (focus) host.term.focus();
  }, [focus, host]);

  useEffect(() => {
    if (terminal.status === "exited") host.exited(terminal.exitCode);
  }, [terminal.status, terminal.exitCode, host]);

  return <div ref={box} className={styles.term} />;
}

/** Keeps every terminal on the tokens when the mode, theme or accent changes. */
export function useTerminalTheme(scope: () => Element | null) {
  useEffect(() => {
    const apply = () => {
      const el = scope();
      if (el) rethemeAll(el);
    };
    const mo = new MutationObserver(apply);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-mode", "data-theme", "data-accent", "style", "class"],
    });
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => {
      mo.disconnect();
      mq.removeEventListener("change", apply);
    };
  }, [scope]);
}
