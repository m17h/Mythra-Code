// The Inbox's selected row, for Ctrl+K (M4.6): its actions, with the keys that do the same. The
// palette reads it when it opens, and nothing changes the selection while the palette is over it.
import type { RowAction } from "./keys.ts";
import type { InboxRow } from "./order.ts";
import type { CardKeys } from "./RequestCard.tsx";

export interface CurrentInbox {
  row: InboxRow | undefined;
  pinned: boolean;
  /** How the row is answered, when it's something to answer and can be now. */
  card: () => CardKeys | null;
  /** Why an action can't be used on the row now, or null. */
  off: (row: InboxRow, action: RowAction) => string | null;
  act: (row: InboxRow, action: RowAction) => void;
  showKeys: () => void;
}

let read: (() => CurrentInbox) | null = null;

/** The page that's open says how to read it, and takes that away when it closes. */
export function offerInbox(next: (() => CurrentInbox) | null) {
  read = next;
}

/** Null while the Inbox isn't on screen. */
export const currentInbox = (): CurrentInbox | null => read?.() ?? null;
