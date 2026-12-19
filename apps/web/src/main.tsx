import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connectWeb } from "./data/connect.ts";
import "./style.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

const client = connectWeb();
if (import.meta.hot) import.meta.hot.dispose(() => client.close());
createRoot(root).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
