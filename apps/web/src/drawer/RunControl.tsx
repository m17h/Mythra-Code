import { selectConnection } from "@mythra/client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useSelector } from "../data/hooks.ts";
import { useFrame } from "../frame/state.tsx";
import { Icon, Spinner } from "../ui/Icon.tsx";
import { matches } from "../ui/keys.ts";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu.tsx";
import { openLink, useRunConfig } from "./data.ts";
import { DrawerIcon } from "./icons.tsx";
import type { Link } from "./links.ts";
import { RunCommands } from "./RunCommands.tsx";
import styles from "./RunControl.module.css";
import { openRunCommands, runView, useRunActions, useRunShared } from "./runState.ts";

/**
 * The Run control (screens.md › The Run control): one split button, the only Run control anywhere.
 * Idle: ▶ Run (F5). Starting or running: the state and its time, which shows or hides the output,
 * then ■ Stop (Shift+F5). Ended with a failure: the code, then ↻ Run again. The ⌄ menu holds the
 * commands, Restart, the run's localhost links, Show output and Edit commands. Every state is the
 * engine's; the clock only counts the time since the engine said it started.
 */
export function RunControl({ threadId, projectId }: { threadId: string; projectId: string }) {
  const frame = useFrame();
  const actions = useRunActions(threadId);
  const { run, live } = actions;
  const { config } = useRunConfig(projectId);
  const shared = useRunShared();
  const ready = useSelector(selectConnection).phase === "ready";
  const view = runView(run, shared.stopped);
  const drawer = frame.drawer(threadId);
  const shown = drawer.open && drawer.tab === "run";
  const command = config?.run ?? null;

  const toggleOutput = () =>
    shown ? frame.toggleDrawer(threadId, false) : frame.toggleDrawer(threadId, true, "run");
  const runNow = () => (command ? void actions.start() : openRunCommands(threadId));

  // F5 runs (restarts while running); Shift+F5 stops. F5 never reloads the window.
  const keys = useRef({ live, runNow, actions, ready });
  keys.current = { live, runNow, actions, ready };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const k = keys.current;
      if (matches(e, "F5")) {
        e.preventDefault();
        if (!k.ready) return;
        if (k.live) void k.actions.restart();
        else k.runNow();
      } else if (matches(e, "Shift+F5")) {
        e.preventDefault();
        if (k.ready && k.live) void k.actions.stop();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const links = run && live ? runLinks(run) : [];

  if (!ready) {
    return (
      // biome-ignore lint/a11y/useSemanticElements: a split button is a group; a fieldset would bring form semantics
      <div className={styles.runc} role="group" aria-label="Run" aria-disabled="true">
        <button
          type="button"
          className={`${styles.part} ${styles.main}`}
          disabled
          data-tip="Waiting for the engine"
        >
          <span className={styles.play}>
            <Icon name="play" size={14} />
          </span>
          <span>Run</span>
        </button>
      </div>
    );
  }

  const menu = (
    <Menu
      label="Run options"
      align="end"
      trigger={(p) => (
        <button
          {...p}
          type="button"
          className={styles.part}
          aria-label="Run options"
          data-tip="Run options"
        >
          <Icon name="chevron-down" size={14} />
        </button>
      )}
    >
      <MenuLabel>Commands</MenuLabel>
      <MenuItem
        icon="play"
        {...(command ? { sub: command } : {})}
        disabled={!command || !actions.canStart}
        reason={command ? "Run isn't available" : "No Run command yet"}
        onSelect={() => (live ? void actions.restart() : void actions.start())}
      >
        {live ? "Restart" : "Run"}
      </MenuItem>
      {config?.beforeEachRun && (
        <MenuItem icon="clock" sub={config.beforeEachRun} disabled onSelect={() => {}}>
          Before each run
        </MenuItem>
      )}
      {links.length > 0 && <MenuSeparator />}
      {links.map((l) => (
        <MenuItem
          key={l.target}
          icon={<DrawerIcon name="external" />}
          onSelect={() => void openLink(l).catch(() => {})}
        >
          Open {l.text.replace(/^https?:\/\//, "").replace(/\/$/, "")}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem icon="terminal" hint="Ctrl+J" onSelect={toggleOutput}>
        {shown ? "Hide output" : "Show output"}
      </MenuItem>
      <MenuItem icon="sliders" onSelect={() => openRunCommands(threadId)}>
        {command ? "Edit commands…" : "Set the Run command…"}
      </MenuItem>
    </Menu>
  );

  const name = command ?? run?.command ?? null;
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a split button is a group; a fieldset would bring form semantics */}
      <div className={styles.runc} role="group" aria-label="Run">
        {view.phase === "idle" ? (
          <button
            type="button"
            className={`${styles.part} ${styles.main}`}
            disabled={!actions.canStart}
            data-tip={name ? `Run ${name}` : "Set a Run command"}
            data-kbd="F5"
            onClick={runNow}
          >
            <span className={styles.play}>
              <Icon name="play" size={14} />
            </span>
            <span>Run</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              className={`${styles.part} ${styles.main}`}
              aria-pressed={shown}
              data-tip={shown ? "Hide output" : "Show output"}
              data-kbd="Ctrl+J"
              onClick={toggleOutput}
            >
              <span className={styles.state}>
                {view.phase === "running" ? (
                  <span key="live" className={`${styles.dot} ${styles.live}`} />
                ) : view.phase === "ended" ? (
                  <span key="fail" className={`${styles.dot} ${styles.fail}`} />
                ) : (
                  <Spinner size={12} />
                )}
              </span>
              <span>{view.label}</span>
              {view.phase === "ended" ? (
                view.detail && <span className={styles.time}>{view.detail}</span>
              ) : (
                <Elapsed since={run?.startedAt} />
              )}
            </button>
            {view.phase === "ended" ? (
              <button
                type="button"
                className={`${styles.part} ${styles.second}`}
                aria-label="Run again"
                data-tip="Run again"
                data-kbd="F5"
                disabled={!actions.canStart}
                onClick={runNow}
              >
                <DrawerIcon name="restart" />
              </button>
            ) : (
              <button
                type="button"
                className={`${styles.part} ${styles.second}`}
                aria-label={name ? `Stop ${name}` : "Stop"}
                data-tip={name ? `Stop ${name}` : "Stop"}
                data-kbd="Shift+F5"
                disabled={view.phase === "stopping" || !actions.canStop}
                onClick={() => void actions.stop()}
              >
                <Icon name="stop" size={12} />
              </button>
            )}
          </>
        )}
        {menu}
      </div>
      <RunCommands
        open={shared.commands === threadId}
        onClose={() => openRunCommands(null)}
        threadId={threadId}
        projectId={projectId}
      />
    </>
  );
}

/** The URLs the run printed, newest first (the engine keeps the last 50), at most three. */
function runLinks(run: { links: readonly { kind: string; text: string; target: string }[] }) {
  const seen = new Set<string>();
  const out: Link[] = [];
  for (const l of [...run.links].reverse()) {
    if (l.kind !== "url" || seen.has(l.target)) continue;
    seen.add(l.target);
    out.push({ kind: "url", text: l.text, target: l.target });
    if (out.length === 3) break;
  }
  return out;
}

const second = (() => {
  let now = Date.now();
  let timer = 0;
  const ls = new Set<() => void>();
  return {
    subscribe(l: () => void) {
      ls.add(l);
      if (ls.size === 1) {
        now = Date.now();
        timer = window.setInterval(() => {
          now = Date.now();
          for (const fn of ls) fn();
        }, 1000);
      }
      return () => {
        ls.delete(l);
        if (!ls.size) window.clearInterval(timer);
      };
    },
    get: () => now,
  };
})();

/** "4:13" since the engine's start time, ticking once a second while shown. */
function Elapsed({ since }: { since: string | undefined }) {
  const now = useSyncExternalStore(second.subscribe, second.get);
  const at = since ? Date.parse(since) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  const s = Math.max(0, Math.floor((now - at) / 1000));
  const text =
    s >= 3600
      ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
      : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  return <span className={styles.time}>{text}</span>;
}
