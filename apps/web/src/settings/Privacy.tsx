// Settings › Privacy (decisions/0023): the one thing Mythra sends about how it's used, its switch, and what
// is received and what never is. The first-run setup has the same switch and lists, the lists behind
// "What's shared" (onboarding/LookStep). A test holds RECEIVED to the report's fields.
import { selectConnection } from "@mythra/client";
import type { UsageReport } from "@mythra/protocol/usage-report";
import { type ReactNode, useId, useState } from "react";
import { useSelector } from "../data/hooks.ts";
import { Icon } from "../ui/Icon.tsx";
import { Switch } from "../ui/Switch.tsx";
import { useEngineSettings, useSettingsWrite } from "./data.ts";
import styles from "./Privacy.module.css";
import { Group, Problem, Row, SectionHead } from "./parts.tsx";

const LABEL = "Share anonymous usage counts";

/** Every field of the report, in words. */
export const RECEIVED: Record<keyof UsageReport, string> = {
  installId: "A random ID made on this computer",
  day: "The date",
  version: "The app version",
  channel: "Whether it's the beta",
  os: "Windows or macOS",
  osVersion: "Its version, such as Windows 11",
  arch: "The type of processor",
  turns: "How many turns ran on each provider and model, for example “Opus 5.6: 14”",
};
const NEVER = [
  "Your chats, prompts or replies",
  "Your code or files",
  "Project or file names",
  "Account names or e-mail addresses",
  "Keys",
];

/** The setup's page may end right under the opener: what it opened would unfold out of sight. */
const bringIntoView = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

function SharedLists({ id, opened }: { id?: string; opened?: boolean }) {
  const list = (title: string, items: readonly string[]) => (
    <div>
      <div className={styles.title}>{title}</div>
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
  return (
    <div id={id} ref={opened ? bringIntoView : undefined} className={styles.shared}>
      {list("What we receive, once a day", Object.values(RECEIVED))}
      {list("What we never receive", NEVER)}
      <p className={styles.address}>We never store your IP address.</p>
    </div>
  );
}

function UsageCountsRow({ children }: { children: ReactNode }) {
  const { settings } = useEngineSettings();
  const w = useSettingsWrite<boolean>(settings);
  const blocked = useSelector(selectConnection).hello?.engine.doNotTrack === true;
  return (
    <Row
      title={LABEL}
      desc={
        <>
          {blocked ? "Off because DO_NOT_TRACK is set on this computer." : children}
          <Problem>{w.error}</Problem>
        </>
      }
    >
      <Switch
        checked={!blocked && w.shown(settings?.usageCounts?.enabled !== false)}
        label={LABEL}
        disabled={blocked || w.disabled}
        onChange={(next) => void w.write(next, { usageCounts: { enabled: next } })}
      />
    </Row>
  );
}

/** For the setup: one sentence, and the lists for whoever wants them. */
export function UsageCountsSetup() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <Group>
      <UsageCountsRow>
        Once a day, Mythra counts how many turns ran on each model, never what's in your chats or
        code.
      </UsageCountsRow>
      <div className={styles.more}>
        <button
          type="button"
          className={styles.opener}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          What's shared
          <Icon name="chevron-down" size={12} />
        </button>
        {open && <SharedLists id={id} opened />}
      </div>
    </Group>
  );
}

export function Privacy() {
  return (
    <>
      <SectionHead title="Privacy" sub="What Mythra tells us about how it's used." />
      <Group>
        <UsageCountsRow>
          It tells us how many people use Mythra Code, how often, and with which models.
        </UsageCountsRow>
        <div className={styles.more}>
          <SharedLists />
        </div>
      </Group>
    </>
  );
}
