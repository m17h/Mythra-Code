import { type BootstrapOptions, connect } from "@mythra/client";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { version } from "../../package.json";
import { openingInFront } from "./foreground.ts";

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

/** A window that stops getting frames without being hidden (covered, minimized) still updates. */
const NO_FRAME_MS = 100;

/**
 * Runs `apply` just before the next frame, so everything the engine sent since the last one costs
 * one render (motion.md, "Performance budget"). A hidden window has no frames to wait for.
 */
export function beforeNextFrame(apply: () => void): void {
  if (document.hidden) {
    apply();
    return;
  }
  const run = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    apply();
  };
  const frame = requestAnimationFrame(run);
  const timer = setTimeout(run, NO_FRAME_MS);
}

export function connectWeb(
  ticket = () => (isTauri() ? invoke("engine_connection") : browserTicket()),
  options: Pick<BootstrapOptions, "createSocket" | "backoff" | "logger" | "schedule"> = {},
) {
  const client = connect({
    schedule: beforeNextFrame,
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
  return isTauri() ? openingInFront(client, invoke) : client;
}
