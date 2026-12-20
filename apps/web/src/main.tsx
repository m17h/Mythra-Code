import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connectWeb } from "./data/connect.ts";
import "./styles/index.css";
import "./style.css";
import { applyAppearance, DEFAULT_APPEARANCE } from "./theme/appearance.ts";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

// Settings › Appearance (M3.20) will pass the saved settings here; until then, the defaults.
applyAppearance(DEFAULT_APPEARANCE);
const client = connectWeb();
if (import.meta.hot) import.meta.hot.dispose(() => client.close());
createRoot(root).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
