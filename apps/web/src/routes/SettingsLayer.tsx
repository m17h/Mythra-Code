import { Suspense, useEffect, useRef } from "react";
import { useSettled } from "../frame/settled.ts";
import { useFrame } from "../frame/state.tsx";
import { IconButton } from "../ui/Button.tsx";
import { usePresence } from "../ui/presence.ts";
import { Tabs } from "../ui/Tabs.tsx";
import { useRefreshLimits } from "../usage/data.ts";
import { settingsClosed, useSettingsNav } from "./nav.ts";
import styles from "./SettingsLayer.module.css";
import { SectionBody } from "./SettingsSections.tsx";
import { SECTION_META, SETTINGS_SECTIONS, type SettingsSection } from "./settings-sections.ts";

const ITEMS = SETTINGS_SECTIONS.map((id) => ({ id, ...SECTION_META[id] }));

/**
 * Settings: a layer over the main area, toolbar included, with the sidebar still there
 * (layout.md › Layers; round 3.2 l-settings-general). It rises 12 px and fades in, and drops 6 px
 * and fades out (motion.md › Layer). The URL names the section (`?settings=general`), so Back and
 * a reload agree with the screen. Back sits on the left, away from the window's own close button.
 */
export function SettingsLayer({ section }: { section?: SettingsSection | undefined }) {
  const nav = useSettingsNav();
  const frame = useFrame();
  const open = section !== undefined;
  const { mounted, state } = usePresence(open, "dur-layer-exit");
  // Opening Settings reads plan limits a minute old again, as the Usage page does (M3.37).
  useRefreshLimits(open);
  const settled = useSettled();
  useEffect(() => {
    if (settled) void SectionBody.preload();
  }, [settled]);
  // While it plays its exit, the layer keeps showing the section it closed on.
  const shown = useRef<SettingsSection>("general");
  if (section) shown.current = section;
  const current = shown.current;

  // Focus moves into the layer when it opens and back to where it was when it closes.
  const layer = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return settingsClosed();
    const before = document.activeElement as HTMLElement | null;
    layer.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    return () => {
      if (before?.isConnected && !before.closest("[inert]")) before.focus({ preventScroll: true });
    };
  }, [open]);

  // A new section starts at its top.
  const main = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the section changes
  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
  }, [current]);

  if (!mounted) return null;
  const { sidebar } = frame.layout;
  return (
    <section
      ref={layer}
      className={styles.layer}
      data-state={state}
      role="dialog"
      aria-label="Settings"
      inert={!open}
    >
      <header
        className={styles.head}
        data-window-drag
        data-sidebar-away={sidebar !== "open" || undefined}
      >
        {sidebar !== "open" && (
          <IconButton
            icon="sidebar"
            label={sidebar === "peek" ? "Hide sidebar" : "Show sidebar"}
            kbd="Ctrl+B"
            data-sidebar-toggle=""
            onClick={frame.toggleSidebar}
          />
        )}
        <IconButton icon="arrow-left" label="Back" kbd="Esc" onClick={nav.close} />
        <h1 className={styles.title}>Settings</h1>
      </header>
      <div className={styles.body}>
        <nav className={styles.nav} aria-label="Settings sections">
          <Tabs
            label="Settings sections"
            orientation="vertical"
            idPrefix="settings"
            items={ITEMS}
            value={current}
            onChange={(id) => nav.go(id as SettingsSection)}
          />
        </nav>
        <div
          ref={main}
          className={styles.main}
          role="tabpanel"
          id={`settings-panel-${current}`}
          aria-labelledby={`settings-tab-${current}`}
        >
          <div key={current} className={styles.in}>
            <Suspense fallback={null}>
              <SectionBody section={current} />
            </Suspense>
          </div>
        </div>
      </div>
    </section>
  );
}
