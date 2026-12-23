import { CallError, selectConnection } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { useFrame } from "../frame/state.tsx";
import { IconButton } from "../ui/Button.tsx";
import { Icon, Spinner } from "../ui/Icon.tsx";
import styles from "./Drawer.module.css";
import { shellName, type Terminal, useRun, useRunConfig, useTerminals } from "./data.ts";
import { DrawerIcon } from "./icons.tsx";
import { logFor } from "./log.ts";
import { RunPanel } from "./RunPanel.tsx";
import { runView, useRunShared } from "./runState.ts";
import { TerminalPanel, useTerminalTheme } from "./TerminalPanel.tsx";
import { disposeHost, loadTerminals } from "./terminalHost.ts";

/**
 * The drawer's inside (screens.md › The Run and Terminal drawer): the header (tabs · + · spacer ·
 * Clear on Run · Hide) and the chosen tab's body. Tabs say what they are: "Run pnpm dev",
 * "Terminal PowerShell", "Terminal 2 Git Bash". The tab is remembered per thread by the frame:
 * "run", "term:<id>", or "terminal", which this resolves to a terminal (opening one if there's none).
 */
const lastTerminal = new Map<string, string>();
/** Terminals whose tab you closed after they ended (the engine keeps them as `exited`). */
const dismissed = new Set<string>();

export function DrawerContent({ threadId, hide }: { threadId: string; hide: ReactNode }) {
  const frame = useFrame();
  const client = useClient();
  const { thread, run } = useRun(threadId);
  const { config } = useRunConfig(thread?.projectId);
  const shared = useRunShared();
  const ready = useSelector(selectConnection).phase === "ready";
  const checkout = useSelector((s) =>
    thread?.checkoutId ? s.entities.checkout.get(thread.checkoutId) : undefined,
  );
  const project = useSelector((s) =>
    thread ? s.entities.project.get(thread.projectId) : undefined,
  );
  const terminals = useTerminals(threadId).filter((t) => !dismissed.has(t.id));
  const pref = frame.drawer(threadId);
  const [opening, setOpening] = useState<string | null>(null);
  const [termError, setTermError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [, setCleared] = useState(0);
  const [focusTerm, setFocusTerm] = useState(false);
  const self = useRef<HTMLDivElement>(null);
  useTerminalTheme(() => self.current);

  // Picking a tab keeps the drawer as it is (toggleDrawer with no side would flip it).
  const isOpen = useRef(pref.open);
  isOpen.current = pref.open;
  const select = (tab: string) => frame.toggleDrawer(threadId, isOpen.current, tab);
  const cwd = run?.cwd ?? checkout?.path ?? project?.path ?? "";

  const busy = useRef(false);
  const openTerminal = async () => {
    if (busy.current) return;
    busy.current = true;
    setTermError(null);
    setOpening("new");
    void loadTerminals();
    const body = self.current?.querySelector<HTMLElement>(`.${styles.body}`);
    const cols = Math.max(20, Math.floor((body?.clientWidth ?? 800) / 7.8));
    const rows = Math.max(5, Math.floor((body?.clientHeight ?? 240) / 18));
    try {
      const r = await client.call("terminal.open", {
        threadId: threadId as ThreadId,
        cols: Math.min(cols, 500),
        rows: Math.min(rows, 200),
      });
      const id = r.result.terminalId;
      setOpening(id);
      setFocusTerm(true);
      select(`term:${id}`);
    } catch (err) {
      setOpening(null);
      setFocusTerm(false);
      setTermError(
        err instanceof CallError && err.code === "CAPABILITY_UNSUPPORTED"
          ? "This engine can't open terminals (node-pty isn't installed with it)."
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      busy.current = false;
    }
  };

  const closeTerminal = (t: Terminal) => {
    const i = terminals.findIndex((x) => x.id === t.id);
    const next = terminals[i + 1] ?? terminals[i - 1];
    dismissed.add(t.id);
    disposeHost(t.id);
    if (lastTerminal.get(threadId) === t.id) lastTerminal.delete(threadId);
    if (pref.tab === `term:${t.id}`) select(next ? `term:${next.id}` : "run");
    else setCleared((n) => n + 1);
    if (t.status !== "exited")
      void client.call("terminal.close", { terminalId: t.id }).catch(() => {});
  };

  // Resolve the remembered tab: "terminal" means one (opened if there's none); a closed one falls back.
  const tab = pref.tab;
  const termId = tab.startsWith("term:") ? tab.slice(5) : null;
  const shownTerm = termId ? terminals.find((t) => t.id === termId) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: resolve when the tab or the list changes
  useEffect(() => {
    if (!pref.open && tab !== "terminal") return;
    if (tab === "terminal") {
      const last = lastTerminal.get(threadId);
      const pick = terminals.find((t) => t.id === last) ?? terminals.at(-1);
      setFocusTerm(true);
      if (pick) select(`term:${pick.id}`);
      else if (ready && !termError) void openTerminal();
      return;
    }
    if (termId && !shownTerm && opening !== termId) {
      const fallback = terminals.at(-1);
      select(fallback ? `term:${fallback.id}` : "run");
    }
    if (shownTerm) {
      lastTerminal.set(threadId, shownTerm.id);
      if (opening === shownTerm.id) setOpening(null);
    }
  }, [tab, terminals.length, shownTerm?.id, ready, pref.open]);

  const view = runView(run, shared.stopped);
  const command = config?.run ?? run?.command ?? null;
  const onRun = tab === "run" || (!termId && tab !== "terminal");

  const tabs: TabSpec[] = [
    {
      id: "run",
      glyph:
        view.phase === "running" ? (
          <span className={`${styles.dot} ${styles.live}`} />
        ) : view.phase === "starting" || view.phase === "stopping" ? (
          <Spinner size={12} />
        ) : view.phase === "ended" ? (
          <span className={`${styles.dot} ${styles.fail}`} />
        ) : (
          <Icon name="play" size={12} />
        ),
      label: "Run",
      meta: command,
      mono: true,
      a11y: `Run${command ? ` ${command}` : ""}, ${view.label === "Run" ? "idle" : view.label.toLowerCase()}`,
    },
    ...terminals.map((t, i) => ({
      id: `term:${t.id}`,
      glyph: <Icon name="terminal" size={14} />,
      label: i ? `Terminal ${i + 1}` : "Terminal",
      meta: t.status === "opening" ? "Starting…" : shellName(t.shell),
      a11y: `${i ? `Terminal ${i + 1}` : "Terminal"}, ${shellName(t.shell)}${t.status === "exited" ? ", ended" : ""}`,
      close: () => closeTerminal(t),
    })),
  ];
  const current = onRun ? "run" : shownTerm ? `term:${shownTerm.id}` : tab;

  return (
    <div ref={self} className={styles.content}>
      <div className={styles.head}>
        <DrawerTabs
          threadId={threadId}
          tabs={tabs}
          value={current}
          onChange={(id) => {
            setFocusTerm(false);
            select(id);
          }}
        />
        <IconButton
          icon="plus"
          size="sm"
          label="New terminal"
          tip="New terminal"
          kbd="Ctrl+`"
          disabled={!ready || opening === "new"}
          onClick={() => void openTerminal()}
        />
        <span className={styles.spacer} />
        {onRun && run && (
          <button
            type="button"
            className={styles.ib}
            aria-label="Clear output"
            data-tip="Clear output"
            onClick={() => {
              logFor(run.outputId).clear();
              setCleared((n) => n + 1);
            }}
          >
            <DrawerIcon name="clear" />
          </button>
        )}
        {hide}
      </div>
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}>
            <Icon name="x" size={12} />
          </button>
        </p>
      )}
      <div
        className={onRun ? styles.body : `${styles.body} ${styles.termBody}`}
        role="tabpanel"
        id={`drawer-${threadId}-panel-${current}`}
        aria-labelledby={`drawer-${threadId}-tab-${current}`}
      >
        {onRun ? (
          <RunPanel
            threadId={threadId}
            run={run}
            command={config?.run ?? null}
            cwd={cwd}
            onLinkError={setNotice}
          />
        ) : shownTerm ? (
          <TerminalPanel key={shownTerm.id} terminal={shownTerm} focus={focusTerm} />
        ) : termError ? (
          <div className={styles.idle}>
            <p>No terminal opened.</p>
            <p className={styles.quiet}>{termError}</p>
          </div>
        ) : (
          <div className={styles.idle}>
            <p className={styles.quiet}>
              <Spinner size={12} /> Opening a terminal in this checkout…
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

interface TabSpec {
  id: string;
  glyph: ReactNode;
  label: string;
  meta: string | null;
  mono?: boolean;
  a11y: string;
  close?: () => void;
}

/** The drawer's tablist: ←/→ and Home/End move and select; Delete or middle-click closes a terminal. */
function DrawerTabs({
  threadId,
  tabs,
  value,
  onChange,
}: {
  threadId: string;
  tabs: TabSpec[];
  value: string;
  onChange: (id: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const idOf = (id: string) => `drawer-${threadId}-tab-${id}`;
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((t) => t.id === value);
    let to = -1;
    if (e.key === "ArrowRight") to = (at + 1) % tabs.length;
    else if (e.key === "ArrowLeft") to = (at - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = tabs.length - 1;
    else if (e.key === "Delete") {
      const t = tabs[at];
      if (t?.close) {
        e.preventDefault();
        t.close();
      }
      return;
    }
    const t = tabs[to];
    if (!t) return;
    e.preventDefault();
    onChange(t.id);
    list.current?.querySelector<HTMLElement>(`#${CSS.escape(idOf(t.id))}`)?.focus();
  };
  return (
    <div
      ref={list}
      role="tablist"
      aria-label="Run and terminal"
      className={styles.tabs}
      onKeyDown={onKey}
    >
      {tabs.map((t) => {
        const selected = t.id === value;
        return (
          <div key={t.id} className={styles.tabWrap} data-selected={selected || undefined}>
            <button
              type="button"
              role="tab"
              id={idOf(t.id)}
              aria-selected={selected}
              aria-controls={`drawer-${threadId}-panel-${t.id}`}
              aria-label={t.a11y}
              tabIndex={selected ? 0 : -1}
              className={styles.tab}
              data-closable={t.close ? "" : undefined}
              onClick={() => onChange(t.id)}
              onAuxClick={(e) => {
                if (e.button === 1 && t.close) {
                  e.preventDefault();
                  t.close();
                }
              }}
            >
              <span className={styles.glyph}>{t.glyph}</span>
              <span>{t.label}</span>
              {t.meta && (
                <span className={t.mono ? `${styles.meta} ${styles.mono}` : styles.meta}>
                  {t.meta}
                </span>
              )}
            </button>
            {t.close && (
              <button
                type="button"
                tabIndex={-1}
                className={styles.x}
                aria-label={`Close ${t.a11y}`}
                data-tip="Close"
                data-kbd="Delete"
                onClick={t.close}
              >
                <Icon name="x" size={12} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
