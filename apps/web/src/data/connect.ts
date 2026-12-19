import { type BootstrapOptions, connect } from "@mythra/client";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { version } from "../../package.json";

async function browserTicket(): Promise<unknown> {
  if (!import.meta.env.DEV) throw new Error("Open this build in the desktop app.");
  const response = await fetch("/__mythra/ticket", {
    method: "POST",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error("Start a local development engine.");
  return response.json();
}

export function connectWeb(
  ticket = () => (isTauri() ? invoke("engine_connection") : browserTicket()),
  options: Pick<BootstrapOptions, "createSocket" | "backoff" | "logger"> = {},
) {
  return connect({
    ...options,
    client: { kind: isTauri() ? "desktop" : "web", version },
    async endpoint() {
      const result = await ticket();
      if (
        !result ||
        typeof result !== "object" ||
        !("wsUrl" in result) ||
        !("ticket" in result) ||
        typeof result.wsUrl !== "string" ||
        !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/ws$/.test(result.wsUrl) ||
        typeof result.ticket !== "string" ||
        !result.ticket
      ) {
        throw new Error("Invalid engine connection");
      }
      return { url: result.wsUrl, auth: { kind: "ticket", ticket: result.ticket } };
    },
  });
}
