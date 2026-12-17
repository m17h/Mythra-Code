import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { createDesktopPresentation } from "./desktopPresentation";
import { hydrateNativeStorage } from "./storage";
import { installContextMenuBlocker } from "./contextMenu";
import { installGlobalErrorCapture } from "./errorLog";
import { failStartup, hasStartupFailed, markStartupReady, registerStartupNotifier, setStartupStage } from "./startup";
import { markDocumentPlatform } from "./platform";
// Global stylesheets in cascade order (shared with the hidden theme preview).
import "./appStyles";

export async function startApplication(): Promise<void> {
  // Tauri can serve index.html when a packaged HTML entry is missing. The
  // hidden preview must never mount the live app from that fallback.
  if (window.location.pathname === "/theme-preview.html") return;
  registerStartupNotifier((command, stage) => {
    void invoke(command, stage ? { stage } : undefined).catch(() => {
      // Browser previews have no native IPC. The native watchdog owns its own
      // independent deadline if an acknowledgement cannot be delivered.
    });
  });
  if (hasStartupFailed()) return;
  try {
    await mountApplication();
  } catch (reason) {
    // The classic bootstrap asset can be unavailable independently of the
    // application graph. Its absence must not drop a hydration/import failure
    // or leave the native watchdog waiting after the fallback is visible.
    failStartup();
    throw reason;
  }
}

async function mountApplication(): Promise<void> {
  installContextMenuBlocker();
  installGlobalErrorCapture();
  // Platform-specific tuning in CSS (for example Windows' heavier text
  // rendering on dark themes, see lumen/tokens.css) keys off this marker.
  markDocumentPlatform();

  // Dev-only primitive gallery (src/dev/UiGallery.tsx). The DEV guard is a
  // compile-time constant, so production bundles drop the import entirely.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("ui-gallery")) {
    const root = document.getElementById("root");
    if (!root) throw new Error("Missing application root");
    const { mountUiGallery } = await import("../dev/UiGallery");
    mountUiGallery(root);
    markStartupReady();
    return;
  }

  setStartupStage("hydration");
  await hydrateNativeStorage();
  if (hasStartupFailed()) return;
  setStartupStage("app-import");
  const [{ default: WorkspaceCoordinator }, { createDesktopRuntime }] = await Promise.all([
    import("../App"), import("./desktopRuntime"),
  ]);
  if (hasStartupFailed()) return;
  setStartupStage("mount");
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing application root");
  const presentation = createDesktopPresentation(root);
  const runtime = createDesktopRuntime();
  const stop = () => {
    runtime.dispose();
    presentation.coordinatorFailed();
  };
  // The coordinator never mounts UI. A renderer retry can tear down the
  // entire visible root without interrupting any of its subscriptions.
  const owner = createRoot(document.createDocumentFragment());
  owner.render(
    <StrictMode>
      <ErrorBoundary label="workspace engine" showError={false} onError={stop}>
        <WorkspaceCoordinator runtime={runtime} presentation={presentation} />
      </ErrorBoundary>
    </StrictMode>,
  );
}
