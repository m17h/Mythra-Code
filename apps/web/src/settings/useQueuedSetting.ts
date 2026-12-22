// One setting the user changes in quick moves (the Inbox's order, starred models, default effort). A move shows at
// once and is saved behind it: one `settings.update` at a time, and moves made meanwhile go out
// together as the next one. A save the engine refuses is dropped and said, never sent again.
import type { SettingsPatch } from "@mythra/protocol";
import { useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { callFailure, type Settings, useEngineSettings } from "./data.ts";

export interface QueuedSetting<T> {
  value: T;
  /** The engine said what's saved. */
  ready: boolean;
  canSave: boolean;
  save: (next: T) => void;
  /** Why the last change wasn't saved. */
  error: string | undefined;
}

export function useQueuedSetting<T extends object | string>(
  read: (settings: Settings | null) => T,
  patch: (value: T) => SettingsPatch,
): QueuedSetting<T> {
  const client = useClient();
  const { settings } = useEngineSettings();
  const canSave = useCanCall("settings.update");
  /** What the user made of it, until the engine's settings are at the revision that saved it. */
  const [wanted, setWanted] = useState<{ value: T; rev: number | null } | null>(null);
  const [error, setError] = useState<string>();
  const queue = useRef<{ next: T | null; busy: boolean }>({ next: null, busy: false });
  const pending =
    wanted && !(wanted.rev !== null && settings && settings.rev >= wanted.rev) ? wanted : null;

  const save = (value: T) => {
    if (!canSave) return;
    setWanted({ value, rev: null });
    setError(undefined);
    queue.current.next = value;
    void send();
  };

  async function send() {
    const q = queue.current;
    if (q.busy) return;
    q.busy = true;
    try {
      while (q.next !== null) {
        const value = q.next;
        q.next = null;
        const { revs } = await client.call("settings.update", { patch: patch(value) });
        const rev = Object.entries(revs).find(([key]) => key.startsWith("settings:"))?.[1];
        // Nothing newer waits: the engine's settings take over once they're at this revision.
        if (q.next === null) setWanted((w) => (w ? { ...w, rev: rev ?? 0 } : w));
      }
    } catch (err) {
      q.next = null;
      setWanted(null);
      setError(callFailure(err));
    } finally {
      q.busy = false;
    }
  }

  return {
    value: pending?.value ?? read(settings),
    ready: settings !== null,
    canSave: canSave && settings !== null,
    save,
    error,
  };
}
