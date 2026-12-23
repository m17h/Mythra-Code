import styles from "../routes/NewThreadPage.module.css";
import { Icon } from "../ui/Icon.tsx";
import { Menu, MenuItem, MenuLabel } from "../ui/Menu.tsx";
import type { Start } from "./useStart.ts";

/** "from main": the branch the thread starts from and lands on (screens.md › New thread). */
export function BranchChip({ start }: { start: Start }) {
  const { branch, branches, current, choose } = start;
  if (!branch) return null;
  return (
    <Menu
      label="Branch"
      trigger={(p) => (
        <button
          {...p}
          type="button"
          className={styles.chip}
          aria-label={`Starts from branch: ${branch}`}
          data-tip="The thread starts from this branch, and its work lands on it"
        >
          <Icon name="branch" size={14} className={styles.chev} />
          <span className={styles.branch}>{branch}</span>
          <Icon name="chevron-down" size={12} className={styles.chev} />
        </button>
      )}
    >
      <MenuLabel>Start from</MenuLabel>
      {branches.map((b) => (
        <MenuItem
          key={b}
          checked={b === branch}
          {...(b === current ? { sub: "Checked out in your project folder" } : {})}
          onSelect={() => choose(b)}
        >
          {b}
        </MenuItem>
      ))}
    </Menu>
  );
}
