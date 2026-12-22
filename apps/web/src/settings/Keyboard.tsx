// Settings › Keyboard: docs/design/system/keyboard.md, read-only and in its order. A shortcut is
// added there first, then here.
import { Fragment } from "react";
import { INBOX_KEYS } from "../inbox/keys.ts";
import { Kbd } from "../ui/Button.tsx";
import { Group, Row, SectionHead } from "./parts.tsx";
import styles from "./Settings.module.css";

type Entry = readonly [does: string, ...keys: string[]];

const GLOBAL: Entry[] = [
  ["Search and commands", "Ctrl+K"],
  ["New thread", "Ctrl+N"],
  ["Inbox", "Ctrl+1"],
  ["Show or hide the sidebar", "Ctrl+B"],
  ["Show or hide agents", "Ctrl+Shift+A"],
  ["Show or hide Run and Terminal", "Ctrl+J"],
  ["Terminal", "Ctrl+`"],
  ["Settings", "Ctrl+,"],
  ["Run, or restart while running", "F5"],
  ["Stop the run", "Shift+F5"],
  ["Stop the agent", "Ctrl+."],
  ["Allow, or answer", "Ctrl+Enter"],
  ["Deny (not while typing)", "Ctrl+Backspace"],
  ["Close a menu, palette or page; leave a sub-agent. Never stops anything", "Esc"],
  ["Back. From a sub-agent, to its thread", "Alt+←"],
  ["Forward", "Alt+→"],
  ["Dictate into the composer (hold)", "Ctrl+Space"],
];

const COMPOSER: Entry[] = [
  ["Send; while the agent works, queue", "Enter"],
  ["New line", "Shift+Enter"],
  ["Steer now, into the running turn", "Ctrl+Enter"],
  ["Give feedback on what's selected in a reply", "Ctrl+Shift+F"],
];

const LISTS: Entry[] = [
  ["Agents panel: move between agents", "↓", "↑", "J", "K"],
  ["Plan: pick the item, or let it go", "Space", "Enter"],
  ["Plan: send the picked items", "Ctrl+Enter"],
  ["Receipt: move between a diff's line numbers", "↓", "↑"],
  ["Receipt: pick several lines", "Shift+↓", "Shift+↑"],
  ["Receipt: write a finding on the line, or on the picked ones", "Enter"],
  ["Receipt: add the finding", "Ctrl+Enter"],
  ["Any list: move, jump, open", "↓", "↑", "Home", "End", "Enter"],
  ["Palette: the item's second action", "Ctrl+Enter"],
  ["Close a terminal tab", "Delete"],
  ["Resize a focused handle by 16 px", "↑", "↓", "←", "→"],
];

function Keys({ entries }: { entries: readonly Entry[] }) {
  return entries.map(([does, ...keys]) => (
    <Row key={does} title={does}>
      <span className={styles.keys}>
        {keys.map((k, i) => (
          <Fragment key={k}>
            {i > 0 && <span className={styles.muted}>·</span>}
            <Kbd keys={k} />
          </Fragment>
        ))}
      </span>
    </Row>
  ));
}

export function Keyboard() {
  return (
    <>
      <SectionHead
        title="Keyboard"
        sub="Everything is one step away. Esc closes things; it never stops an agent. A held key never answers two requests."
      />
      <Group title="Everywhere">
        <Keys entries={GLOBAL} />
      </Group>
      <Group title="Composer">
        <Keys entries={COMPOSER} />
      </Group>
      <Group title="Inbox">
        <Keys entries={INBOX_KEYS.flatMap((g) => g.keys)} />
      </Group>
      <Group title="Lists and panels">
        <Keys entries={LISTS} />
      </Group>
    </>
  );
}
