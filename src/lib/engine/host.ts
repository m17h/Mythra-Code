/**
 * The engine's only door to the native host: command calls and host events.
 *
 * Engine modules take an `EngineHost` as a parameter instead of importing
 * `@tauri-apps/api` themselves, so the same code can later run in a dedicated
 * engine webview or behind a relay without edits. `tauriEngineHost` is the
 * default and behaves exactly like calling `invoke` / `listen` directly.
 *
 * `listen` hands the handler the event payload only. The Tauri event wrapper
 * (`event`, `id`, `windowLabel`) is a transport detail no engine module reads.
 *
 * No React, Zustand or DOM imports here.
 */
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";

export type EngineUnlisten = () => void;

export interface EngineHost {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: (payload: T) => void): Promise<EngineUnlisten>;
}

export const tauriEngineHost: EngineHost = {
  invoke: <T>(command: string, args?: Record<string, unknown>) => tauriInvoke<T>(command, args),
  listen: <T>(event: string, handler: (payload: T) => void) =>
    tauriListen<T>(event, ({ payload }) => handler(payload)),
};
