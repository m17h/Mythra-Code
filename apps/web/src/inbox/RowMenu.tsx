// ⋯ on an Inbox row (M4.6): everything its keys do, with the keys beside it. What can't be done now
// is off, with the reason on hover.
import { IconButton } from "../ui/Button.tsx";
import type { IconName } from "../ui/Icon.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { ROW_KEYS, type RowAction } from "./keys.ts";
import type { InboxRow } from "./order.ts";
import { surfaceOf } from "./rows.ts";

export const ACTION_ICON: Record<RowAction, IconName> = {
  open: "arrow-right",
  thread: "arrow-right",
  receipt: "file",
  land: "land",
  archive: "archive",
  pin: "pin",
  up: "arrow-up",
  down: "arrow-down",
};

export function actionLabel(row: InboxRow, action: RowAction, pinned: boolean): string {
  switch (action) {
    case "open":
      return surfaceOf(row).kind === "receipt" ? "Open Receipt" : "Open thread";
    case "thread":
      return "Open thread";
    case "receipt":
      return "Open Receipt";
    case "land":
      return "Land…";
    case "archive":
      return "Archive";
    case "pin":
      return pinned ? "Unpin" : "Pin on top";
    case "up":
      return "Move up";
    case "down":
      return "Move down";
  }
}

export interface RowMenuProps {
  row: InboxRow;
  pinned: boolean;
  off: (row: InboxRow, action: RowAction) => string | null;
  act: (row: InboxRow, action: RowAction) => void;
}

export function RowMenu({ row, pinned, off, act }: RowMenuProps) {
  const item = (action: RowAction) => {
    const why = off(row, action);
    return (
      <MenuItem
        icon={ACTION_ICON[action]}
        hint={ROW_KEYS[action]}
        disabled={why !== null}
        {...(why === null ? {} : { reason: why })}
        onSelect={() => act(row, action)}
      >
        {actionLabel(row, action, pinned)}
      </MenuItem>
    );
  };
  return (
    <Menu
      label={`Actions for “${row.title}”`}
      align="end"
      trigger={(p) => (
        <IconButton {...p} icon="more" size="sm" label="Actions" tip="More" tabIndex={-1} />
      )}
    >
      {item("thread")}
      {item("receipt")}
      {item("land")}
      <MenuSeparator />
      {item("pin")}
      {item("up")}
      {item("down")}
      <MenuSeparator />
      {item("archive")}
    </Menu>
  );
}
