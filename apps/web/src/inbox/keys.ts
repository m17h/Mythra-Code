// The Inbox's keys (docs/design/system/keyboard.md › Inbox) in one table: what the page listens for,
// and what its menus, its shortcuts dialog, Ctrl+K and Settings › Keyboard show.

/** What can be done with the selected row, each with its key. */
export const ROW_KEYS = {
  open: "Enter",
  thread: "T",
  receipt: "R",
  land: "L",
  archive: "E",
  pin: "P",
  up: "Alt+↑",
  down: "Alt+↓",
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
      ["Unfold or fold a section", "→", "←"],
    ],
  },
  {
    title: "Open and answer",
    keys: [
      ["Open its Receipt, or else its thread", ROW_KEYS.open],
      ["Open its thread", ROW_KEYS.thread],
      ["Open its Receipt", ROW_KEYS.receipt],
      ["Allow once, or deliver held results", "Ctrl+Enter"],
      ["Deny, or dismiss held results", "Ctrl+Backspace"],
    ],
  },
  {
    title: "Finish",
    keys: [
      ["Land a kept attempt (it asks how first)", ROW_KEYS.land],
      ["Archive the thread, with Undo", ROW_KEYS.archive],
    ],
  },
  {
    title: "Order",
    keys: [
      ["Pin on top, or unpin", ROW_KEYS.pin],
      ["Move up or down in its section", ROW_KEYS.up, ROW_KEYS.down],
      ["Show these shortcuts", HELP_KEY],
    ],
  },
];
