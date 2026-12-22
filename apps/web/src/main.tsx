import { isTauri } from "@tauri-apps/api/core";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connectWeb } from "./data/connect.ts";
import { CaptionButtons } from "./frame/CaptionButtons.tsx";
import { appChrome, followWindow, installWindowDrag } from "./frame/chrome.ts";
import { followClicks } from "./frame/notifications.ts";
import "./styles/index.css";
import { startAppearance } from "./theme/persist.ts";
import { followMode } from "./theme/shell.ts";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

// The saved appearance; public/appearance-boot.js already set the mode before the first paint.
startAppearance();
// Windows' desktop app draws its own frame (layout.md › Platform): every header leaves the caption
// zone free, the top bars drag the window, and the caption buttons get a root of their own.
const chrome = appChrome();
if (chrome) {
  document.documentElement.dataset.caption = "app";
  installWindowDrag();
}
if (isTauri()) {
  followMode();
  // Without it the caption buttons still work, Restore just reads Maximize, and the app stays where it
  // was when its window comes back from the tray.
  followWindow().catch(() => {});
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
if (chrome) {
  createRoot(document.body.appendChild(document.createElement("div"))).render(
    <StrictMode>
      <CaptionButtons />
    </StrictMode>,
  );
}
