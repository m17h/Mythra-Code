// What Ctrl+K offers over the Inbox (M4.6): the selected item's actions, each with its key, and the
// page's shortcuts. Elsewhere it offers none of them.
import { currentInbox } from "../inbox/current.ts";
import { HELP_KEY, ROW_KEYS, type RowAction } from "../inbox/keys.ts";
import { ACTION_ICON, actionLabel } from "../inbox/RowMenu.tsx";
import { Icon } from "../ui/Icon.tsx";
import type { PaletteItem } from "./types.ts";

/** In the order they're offered: what the footer says Enter does, and other words that find it. */
const OFFERED: readonly [action: RowAction, verb: string, ...words: string[]][] = [
  ["receipt", "open", "review", "inbox"],
  ["thread", "open", "inbox"],
  ["land", "choose how", "merge", "pull request", "inbox"],
  ["pin", "pin", "keep on top", "inbox"],
  ["up", "move", "reorder", "order", "inbox"],
  ["down", "move", "reorder", "order", "inbox"],
  ["archive", "archive", "put away", "inbox"],
];

export function inboxItems(): PaletteItem[] {
  const inbox = currentInbox();
  if (!inbox) return [];
  const { row, pinned } = inbox;
  const items = row
    ? OFFERED.map(([id, verb, ...keywords]): PaletteItem => {
        const off = inbox.off(row, id);
        return {
          id: `action:inbox-${id}`,
          group: "Actions",
          label: actionLabel(row, id, pinned),
          sub: row.title,
          icon: <Icon name={ACTION_ICON[id]} size={16} />,
          keys: ROW_KEYS[id],
          keywords,
          suggested: off === null,
          primary: {
            label: id === "pin" && pinned ? "unpin" : verb,
            run: () => inbox.act(row, id),
            disabled: off ?? undefined,
          },
        };
      })
    : [];
  items.push({
    id: "action:inbox-keys",
    group: "Actions",
    label: "Inbox shortcuts",
    icon: <Icon name="keyboard" size={16} />,
    keys: HELP_KEY,
    keywords: ["keyboard", "keys", "help"],
    suggested: true,
    primary: { label: "open", run: inbox.showKeys },
  });
  return items;
}
