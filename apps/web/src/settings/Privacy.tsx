// Settings › Privacy (decisions/0023, 0024): the one thing Mythra sends about how it's used, why, and what
// is received and what never is. It has no switch, so nothing here may read as if it had one. The first-run
// setup says it in a sentence, with the same lists behind "What's shared" (onboarding/LookStep). A test
// holds RECEIVED to the report's fields.
import type { UsageReport } from "@mythra/protocol/usage-report";
import { useId, useState } from "react";
import { Icon } from "../ui/Icon.tsx";
import styles from "./Privacy.module.css";
import { Group, SectionHead } from "./parts.tsx";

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

/** For the setup: one sentence, and the lists for whoever wants them. */
export function UsageCountsSetup() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className={styles.note} aria-label="Anonymous usage counts">
      <p className={styles.sentence}>
        Once a day, Mythra sends us anonymous counts, such as how many turns ran on each model, and
        never what's in your chats or code.{" "}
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
      </p>
      {open && <SharedLists id={id} opened />}
    </section>
  );
}

export function Privacy() {
  return (
    <>
      <SectionHead
        title="Privacy"
        sub="Once a day, Mythra sends us anonymous counts. They tell us how many people use it, how often, and with which models."
      />
      <Group>
        <SharedLists />
      </Group>
    </>
  );
}
