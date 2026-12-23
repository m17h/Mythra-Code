import { Outlet, useLocation, useSearch } from "@tanstack/react-router";
import { type CSSProperties, Suspense, useEffect } from "react";
import { DiskHost } from "../disk/DiskDialog.tsx";
import { OnboardingHost } from "../onboarding/OnboardingHost.tsx";
import { useOnboardingOpen } from "../onboarding/progress.ts";
import { Palette } from "../palette/Palette.tsx";
import { useProjectLayerOpen } from "../project/nav.ts";
import { ProjectLayers } from "../project/ProjectLayers.tsx";
import { rememberLocation } from "../routes/last.ts";
import { SettingsLayer } from "../routes/SettingsLayer.tsx";
import type { SettingsSection } from "../routes/settings-sections.ts";
import { ToastProvider, ToastRegion } from "../ui/Toast.tsx";
import { TooltipLayer } from "../ui/Tooltip.tsx";
import { AgentsPanel } from "./AgentsPanel.tsx";
import { RemoveProjectHost } from "./cleanup/RemoveProject.tsx";
import { EngineBanner } from "./EngineBanner.tsx";
import styles from "./Frame.module.css";
import { useFrameKeys } from "./keys.ts";
import { OnScreen } from "./notifications.ts";
import { Opening } from "./opening.ts";
import { Sidebar } from "./Sidebar.tsx";
import { FrameProvider, useFrame } from "./state.tsx";
import { Toolbar } from "./Toolbar.tsx";

/**
 * The app frame (layout.md): sidebar · toolbar over the main area · the view · the Agents panel,
 * with Settings as a layer over the main area. The root route renders it; pages render into the
 * view through the Outlet.
 */
export function Frame() {
  return (
    <ToastProvider>
      <FrameProvider>
        <FrameView />
      </FrameProvider>
    </ToastProvider>
  );
}

const px = (v: number | null) => (v === null ? undefined : `${v}px`);

function FrameView() {
  const frame = useFrame();
  const { layout, prefs } = frame;
  const { settings } = useSearch({ strict: false }) as { settings?: SettingsSection };
  const { pathname } = useLocation();
  const projectLayer = useProjectLayerOpen();
  const onboarding = useOnboardingOpen();
  useFrameKeys();

  // Going somewhere closes a peeked sidebar, and the app reopens where you were.
  const { closePeek } = frame;
  useEffect(() => {
    closePeek();
    rememberLocation(pathname.replace(/\/agents\/.*$/, ""));
  }, [pathname, closePeek]);

  const sizes = {
    "--sidebar-w": px(prefs.sidebarW),
    "--agents-w": px(prefs.agentsW),
    "--drawer-h": px(prefs.drawerH),
  } as CSSProperties;

  return (
    <div
      ref={frame.root}
      className={styles.app}
      data-sidebar={layout.sidebar}
      data-agents={layout.agents}
      style={sizes}
    >
      {/* The first-run setup covers all of it, and what's under it stays mounted. */}
      <div className={styles.under} inert={onboarding}>
        <Sidebar />
        <div className={styles.main}>
          {/* Under a layer nothing takes focus or clicks; it stays mounted, so its place is kept. */}
          <div className={styles.under} inert={settings !== undefined || projectLayer}>
            <Toolbar />
            <EngineBanner />
            <main className={styles.view} aria-label="Conversation">
              <Suspense fallback={null}>
                <Outlet />
              </Suspense>
            </main>
            <AgentsPanel />
          </div>
          <ToastRegion />
          <ProjectLayers />
          <SettingsLayer section={settings} />
        </div>
      </div>
      <OnboardingHost />
      <TooltipLayer />
      <DiskHost />
      <RemoveProjectHost />
      <Palette />
      <Opening />
      <OnScreen />
    </div>
  );
}
