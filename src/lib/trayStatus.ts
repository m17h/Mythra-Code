import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { loadStored, storeValue } from "./storage";

/**
 * Optional menu bar / notification area status. A per-device preference
 * that applies immediately; off by default.
 */
const KEY = "kiwi.trayStatus";
// This module can be evaluated in the startup shared chunk, before native
// hydration restores the preference. Defer the read until the UI asks for it.
let enabled: boolean | undefined;
const BACKGROUND_KEY = "kiwi.keepRunningOnClose";
let background: boolean | undefined;
function backgroundEnabled(): boolean {
  return background ??= loadStored<boolean>(BACKGROUND_KEY, false) === true;
}

export function useKeepRunningOnClose(): boolean {
  return useSyncExternalStore(subscribe, backgroundEnabled, () => false);
}

export function setKeepRunningOnClose(value: boolean): void {
  if (value === backgroundEnabled()) return;
  background = value;
  storeValue(BACKGROUND_KEY, value);
  for (const listener of listeners) listener();
}
const listeners = new Set<() => void>();

function trayStatusEnabled(): boolean {
  return enabled ??= loadStored<boolean>(KEY, false) === true;
}

export function setTrayStatusEnabled(value: boolean): void {
  if (value === trayStatusEnabled()) return;
  enabled = value;
  if (!value) setKeepRunningOnClose(false);
  storeValue(KEY, value);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTrayStatusEnabled(): boolean {
  return useSyncExternalStore(subscribe, trayStatusEnabled, () => false);
}

export async function configureTrayStatus(value: boolean, keepRunning = false): Promise<void> {
  if (!isTauri()) return;
  await invoke("tray_configure", { enabled: value, keepRunning });
}

/** `machine` names the other device on screen, if there is one. */
export async function updateTrayStatus(working: number, approvals: number, machine: string | null = null): Promise<void> {
  if (!isTauri()) return;
  await invoke("tray_status", { working, approvals, machine });
}
