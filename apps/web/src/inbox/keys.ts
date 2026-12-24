// The Inbox's keys (docs/design/system/keyboard.md › Inbox) in one table: what the page listens for,
// and what its menus, its shortcuts dialog, Ctrl+K and Settings › Keyboard show.

/** What can be done with the selected row, each with its key. */
export const ROW_KEYS = {
  open: "Enter",
  receipt: "R",
  seen: "S",
  archive: "E",
} as const;

export type RowAction = keyof typeof ROW_KEYS;

export const HELP_KEY = "?";

type Entry = readonly [does: string, ...keys: string[]];

export const INBOX_KEYS: readonly { title: string; keys: readonly Entry[] }[] = [
  {
    title: "Move",
    keys: [
      ["Next or previous item", "J", "K", "↓", "↑"],
      ["First or last item", "Home", "End"],
      ["Unfold or fold Working", "→", "←"],
    ],
  },
  {
    title: "Open and answer",
    keys: [
      ["Open its thread", ROW_KEYS.open],
      ["Open its Receipt", ROW_KEYS.receipt],
      ["Allow once, or send what's held", "Ctrl+Enter"],
      ["Deny, or drop what's held", "Ctrl+Backspace"],
    ],
  },
  {
    title: "Put away",
    keys: [
      ["Mark as seen", ROW_KEYS.seen],
      ["Archive the thread, with Undo", ROW_KEYS.archive],
      ["Show these shortcuts", HELP_KEY],
    ],
  },
];
