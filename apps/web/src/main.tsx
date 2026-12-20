import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connectWeb } from "./data/connect.ts";
import "./styles/index.css";
import { startAppearance } from "./theme/persist.ts";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

// The saved appearance; public/appearance-boot.js already set the mode before the first paint.
startAppearance();
const client = connectWeb();
if (import.meta.hot) import.meta.hot.dispose(() => client.close());
createRoot(root).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
