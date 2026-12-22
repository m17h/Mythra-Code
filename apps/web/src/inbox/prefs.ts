// The user's pins and order (`settings.inbox`, M4.6). A move shows at once and is saved behind it:
// one `settings.update` at a time, and moves made meanwhile go out together as the next one. A save
// the engine refuses is dropped and said, never sent again.
import { DEFAULT_INBOX_SETTINGS, type InboxSettings } from "@mythra/protocol";
import { useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { callFailure, useEngineSettings } from "../settings/data.ts";

export interface InboxPrefs {
  prefs: InboxSettings;
  /** The engine said what's saved, so the order on screen can be the user's. */
  ready: boolean;
  canSave: boolean;
  save: (next: InboxSettings) => void;
  /** Why the last change wasn't saved. */
  error: string | undefined;
}

export function useInboxPrefs(): InboxPrefs {
  const client = useClient();
  const { settings } = useEngineSettings();
  const canSave = useCanCall("settings.update");
  /** What the user made of it, until the engine's settings are at the revision that saved it. */
  const [wanted, setWanted] = useState<{ inbox: InboxSettings; rev: number | null } | null>(null);
  const [error, setError] = useState<string>();
  const queue = useRef<{ next: InboxSettings | null; busy: boolean }>({ next: null, busy: false });
  const saved = settings?.inbox ?? DEFAULT_INBOX_SETTINGS;
  const pending =
    wanted && !(wanted.rev !== null && settings && settings.rev >= wanted.rev) ? wanted : null;

  const save = (inbox: InboxSettings) => {
    if (!canSave) return;
    setWanted({ inbox, rev: null });
    setError(undefined);
    queue.current.next = inbox;
    void send();
  };

  async function send() {
    const q = queue.current;
    if (q.busy) return;
    q.busy = true;
    try {
      while (q.next) {
        const inbox = q.next;
        q.next = null;
        const { revs } = await client.call("settings.update", { patch: { inbox } });
        const rev = Object.entries(revs).find(([key]) => key.startsWith("settings:"))?.[1];
        // Nothing newer waits: the engine's settings take over once they're at this revision.
        if (!q.next) setWanted((w) => (w ? { ...w, rev: rev ?? 0 } : w));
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
    prefs: pending?.inbox ?? saved,
    ready: settings !== null,
    canSave: canSave && settings !== null,
    save,
    error,
  };
}
