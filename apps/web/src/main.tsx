import { isTauri } from "@tauri-apps/api/core";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connectWeb } from "./data/connect.ts";
import { CaptionButtons } from "./frame/CaptionButtons.tsx";
import {
  appChrome,
  followWindow,
  installWindowDrag,
  onWindowState,
  windowState,
} from "./frame/chrome.ts";
import { followEngineWait } from "./frame/engineWait.ts";
import { followClicks } from "./frame/notifications.ts";
import "./styles/index.css";
import { startAppearance } from "./theme/persist.ts";
import { followMode } from "./theme/shell.ts";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

// The saved appearance; public/appearance-boot.js already set the mode before the first paint.
startAppearance();
// The desktop app's frame (layout.md › Platform): every header leaves the window's buttons free, and the
// top bars drag the window. On Windows the app draws those buttons, in a root of their own.
const chrome = appChrome();
if (chrome) {
  document.documentElement.dataset.caption = chrome;
  installWindowDrag();
  // In full screen macOS takes its buttons away, and the headers take their room back.
  onWindowState(() => {
    document.documentElement.toggleAttribute("data-fullscreen", windowState().fullscreen);
  });
}
if (isTauri()) {
  followMode();
  // Without it the caption buttons still work, Restore just reads Maximize, and the app stays where it
  // was when its window comes back from the tray.
  followWindow().catch(() => {});
  followEngineWait().catch(() => {});
  // Asked before the page draws: a notification's click may be what opened this window.
  void followClicks();
}
if (import.meta.env.DEV && location.hash.startsWith("#/dev/welcome-scene")) {
  // The welcome scene alone, with no engine. The condition is false in a build, so none of it ships.
  void import("./brand/welcome-scene/DevPage.tsx").then(({ DevPage }) =>
    createRoot(root).render(
      <StrictMode>
        <DevPage />
      </StrictMode>,
    ),
  );
} else {
  const client = connectWeb();
  if (import.meta.hot) import.meta.hot.dispose(() => client.close());
  createRoot(root).render(
    <StrictMode>
      <App client={client} />
    </StrictMode>,
  );
}
if (chrome === "app") {
  createRoot(document.body.appendChild(document.createElement("div"))).render(
    <StrictMode>
      <CaptionButtons />
    </StrictMode>,
  );
}
