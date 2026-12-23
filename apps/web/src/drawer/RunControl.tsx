import { selectConnection } from "@mythra/client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSelector } from "../data/hooks.ts";
import { ticker } from "../frame/clock.ts";
import { useFrame } from "../frame/state.tsx";
import { Icon, Spinner } from "../ui/Icon.tsx";
import { matches } from "../ui/keys.ts";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu.tsx";
import { errorText, openLink, useRunConfig } from "./data.ts";
import { DrawerIcon } from "./icons.tsx";
import { RunCommands } from "./RunCommands.tsx";
import styles from "./RunControl.module.css";
import { openRunCommands, runName, runView, useRunActions, useRunShared } from "./runState.ts";

/**
 * The Run control (screens.md › The Run control): one split button, the only Run control anywhere.
 * Idle: ▶ Run (F5), which starts the project's default command, or offers to set one up. Starting or
 * running: the state and its time, which shows or hides the output, Open for the page it serves, then
 * ■ Stop (Shift+F5). Ended with a failure: the code, then ↻ Run again. The ⌄ menu lists every command
 * (picking one while another runs switches to it), Show output and Edit commands. Every state is the
 * engine's; the clock only counts the time since the engine said it started.
 */
export function RunControl({ threadId, projectId }: { threadId: string; projectId: string }) {
  const frame = useFrame();
  const actions = useRunActions(threadId);
  const { run, live } = actions;
  const { config } = useRunConfig(projectId);
  const shared = useRunShared();
  const ready = useSelector(selectConnection).phase === "ready";
  const view = runView(run);
  const drawer = frame.drawer(threadId);
  const shown = drawer.open && drawer.tab === "run";
  const commands = config?.commands ?? [];
  const command = commands[0];
  const [openError, setOpenError] = useState<string>();

  const toggleOutput = () =>
    shown ? frame.toggleDrawer(threadId, false) : frame.toggleDrawer(threadId, true, "run");
  // What failed runs again; otherwise the default starts.
  const failed = view.phase === "ended" ? commands.find((c) => c.id === run?.commandId) : undefined;
  const runNow = () => (command ? void actions.start(failed?.id) : openRunCommands(threadId));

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
        if (k.live) void k.actions.start();
        else k.runNow();
      } else if (matches(e, "Shift+F5")) {
        e.preventDefault();
        if (k.ready && k.live) void k.actions.stop();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const page = view.phase === "running" ? run?.url : undefined;
  const openPage = async (url: string) => {
    setOpenError(undefined);
    await openLink({ kind: "url", text: url, target: url }).catch((err: unknown) =>
      setOpenError(errorText(err)),
    );
  };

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
      {commands.length > 0 && <MenuLabel>Commands</MenuLabel>}
      {commands.map((c, i) => {
        const again = live && c.id === run?.commandId;
        return (
          <MenuItem
            key={c.id}
            icon={again ? "restart" : "play"}
            sub={c.run}
            {...(i === 0 && !live ? { hint: "F5" } : {})}
            disabled={!actions.canStart}
            reason="This device can't start Run"
            onSelect={() => void actions.start(c.id)}
          >
            {again ? `Restart ${c.name}` : c.name}
          </MenuItem>
        );
      })}
      {commands.length > 0 && <MenuSeparator />}
      <MenuItem icon="terminal" hint="Ctrl+J" onSelect={toggleOutput}>
        {shown ? "Hide output" : "Show output"}
      </MenuItem>
      <MenuItem icon="sliders" onSelect={() => openRunCommands(threadId)}>
        {command ? "Edit commands…" : "Set up Run…"}
      </MenuItem>
    </Menu>
  );

  const name = run ? runName(run) : "Run";
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a split button is a group; a fieldset would bring form semantics */}
      <div className={styles.runc} role="group" aria-label="Run">
        {view.phase === "idle" ? (
          <button
            type="button"
            className={`${styles.part} ${styles.main}`}
            disabled={!actions.canStart}
            data-tip={command ? `Run ${command.name}` : "Set up Run"}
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
            {page && (
              <button
                type="button"
                className={`${styles.part} ${styles.second}`}
                aria-label={`Open ${page}`}
                data-tip={
                  openError ?? `Open ${page.replace(/^https?:\/\//, "").replace(/\/$/, "")}`
                }
                onClick={() => void openPage(page)}
              >
                <DrawerIcon name="external" />
                Open
              </button>
            )}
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
                aria-label={`Stop ${name}`}
                data-tip={`Stop ${name}`}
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
        runNow={live || !actions.canStart ? undefined : () => void actions.start()}
      />
    </>
  );
}

const second = ticker(1000);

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
