import { type ReactNode, useSyncExternalStore } from "react";
import type { Mode } from "../theme/appearance.ts";
import { getAppearance, setAppearance, subscribeAppearance } from "../theme/persist.ts";
import { Kbd } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import styles from "./SettingsLayer.module.css";
import type { SettingsSection } from "./settings-sections.ts";

/**
 * What each Settings section says. They hold their place: the frame (M2.7) owns the layer and the
 * mode switch; the items named below fill the rest in (round 3.2 shows what each becomes).
 */
const COPY: Record<SettingsSection, { title: string; sub: string; later?: string }> = {
  general: {
    title: "General",
    sub: "What closing the window does, how new threads get their names, and what Mythra tells you.",
    later: "Closing the window and thread titles arrive here next.",
  },
  appearance: {
    title: "Appearance",
    sub: "Changes apply as you make them.",
    later: "Themes, accent, fonts and density arrive here next.",
  },
  providers: {
    title: "Providers",
    sub: "The agents Mythra runs, and how each one is paid for.",
    later: "Each provider's sign-in, models and billing arrive here next.",
  },
  subagents: {
    title: "Sub-agents",
    sub: "An agent can start sub-agents to split up its work. Sub-agents work for that agent: they ask it, not you, and they can't start sub-agents of their own.",
    later: "Guidance on when to use other models arrives here next.",
  },
  relay: {
    title: "Agent Relay",
    sub: "Keeps your skills and your own instruction files the same on every computer.",
    later: "What Relay found, and what each agent sees, arrives here next.",
  },
  keyboard: {
    title: "Keyboard",
    sub: "Everything is one step away. Esc closes things; it never stops an agent.",
  },
};

/** keyboard.md, in its order. */
const KEYS: [string, string][] = [
  ["Search and commands", "Ctrl+K"],
  ["New thread", "Ctrl+N"],
  ["Inbox", "Ctrl+1"],
  ["Show or hide the sidebar", "Ctrl+B"],
  ["Show or hide agents", "Ctrl+Shift+A"],
  ["Show or hide Run and Terminal", "Ctrl+J"],
  ["Terminal", "Ctrl+`"],
  ["Run", "F5"],
  ["Stop the run", "Shift+F5"],
  ["Stop the agent", "Ctrl+."],
  ["Allow, or answer", "Ctrl+Enter"],
  ["Deny", "Ctrl+Backspace"],
  ["Settings", "Ctrl+,"],
  ["Back. From a sub-agent, to its thread (so do Esc and the Back button)", "Alt+←"],
  ["Forward", "Alt+→"],
  ["Close a menu, palette or page; leave a sub-agent", "Esc"],
];

const MODES: { value: Mode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function Row({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <div className={styles.rowText}>
        <div className={styles.rowTitle}>{title}</div>
        {desc && <div className={styles.rowDesc}>{desc}</div>}
      </div>
      <div className={styles.rowEnd}>{children}</div>
    </div>
  );
}

function ModeRow() {
  const mode = useSyncExternalStore(subscribeAppearance, () => getAppearance().mode);
  return (
    <Row title="Mode" desc="System follows Windows, and changes when it does.">
      <div className={styles.seg}>
        <Segmented
          label="Mode"
          options={MODES}
          value={mode}
          onChange={(m) => setAppearance({ mode: m })}
        />
      </div>
    </Row>
  );
}

export function SectionBody({ section }: { section: SettingsSection }) {
  const copy = COPY[section];
  return (
    <>
      <h2 className={styles.setTitle}>{copy.title}</h2>
      <p className={styles.setSub}>{copy.sub}</p>
      {section === "appearance" && (
        <div className={styles.group}>
          <div className={styles.rows}>
            <ModeRow />
          </div>
        </div>
      )}
      {section === "keyboard" && (
        <div className={styles.group}>
          <div className={styles.rows}>
            {KEYS.map(([label, keys]) => (
              <Row key={keys} title={label}>
                <Kbd keys={keys} />
              </Row>
            ))}
          </div>
        </div>
      )}
      {copy.later && <p className={styles.later}>{copy.later}</p>}
    </>
  );
}
