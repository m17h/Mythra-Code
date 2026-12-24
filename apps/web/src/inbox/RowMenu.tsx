// ⋯ on an Inbox row: everything its keys do, with the keys beside it. What can't be done now is off,
// with the reason on hover.
import { IconButton } from "../ui/Button.tsx";
import type { IconName } from "../ui/Icon.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { ROW_KEYS, type RowAction } from "./keys.ts";
import type { DeskEntry } from "./model.ts";

export const ACTIONS: Record<RowAction, { label: string; icon: IconName }> = {
  open: { label: "Open thread", icon: "arrow-right" },
  receipt: { label: "Open Receipt", icon: "file" },
  seen: { label: "Mark as seen", icon: "check" },
  archive: { label: "Archive", icon: "archive" },
};

export function RowMenu({
  row,
  off,
  act,
}: {
  row: DeskEntry;
  off: (row: DeskEntry, action: RowAction) => string | null;
  act: (row: DeskEntry, action: RowAction) => void;
}) {
  const item = (action: RowAction) => {
    const why = off(row, action);
    return (
      <MenuItem
        icon={ACTIONS[action].icon}
        hint={ROW_KEYS[action]}
        disabled={why !== null}
        {...(why === null ? {} : { reason: why })}
        onSelect={() => act(row, action)}
      >
        {ACTIONS[action].label}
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
      {item("open")}
      {item("receipt")}
      <MenuSeparator />
      {item("seen")}
      {item("archive")}
    </Menu>
  );
}
