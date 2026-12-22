// The user's pins and order (`settings.inbox`, M4.6), saved behind each move (useQueuedSetting).
import { DEFAULT_INBOX_SETTINGS, type InboxSettings } from "@mythra/protocol";
import { useQueuedSetting } from "../settings/useQueuedSetting.ts";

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
  const { value, ...rest } = useQueuedSetting<InboxSettings>(
    (s) => s?.inbox ?? DEFAULT_INBOX_SETTINGS,
    (inbox) => ({ inbox }),
  );
  return { prefs: value, ...rest };
}
