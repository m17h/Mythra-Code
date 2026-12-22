// "What is Agent Relay?" (decisions/0017, 11): what Settings › Agent Relay shows when Relay isn't on
// this computer, and the dialog that shows the app, says what it's for, with Mythra and without, and
// leads to its download. The pictures are mythra.work's own, kept in the app so they show offline.
import { useState } from "react";
import { errorText, openLink } from "../../drawer/data.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Segmented } from "../../ui/Field.tsx";
import { Problem } from "../parts.tsx";
import styles from "./AboutRelay.module.css";
import appIcon from "./icon.svg";
import machines from "./machines.webp";
import skills from "./skills.webp";

/** Its own place on the site, with the downloads for Windows and macOS. */
export const RELAY_URL = "https://mythra.work/#agent-relay";

const SHOTS = [
  {
    value: "skills",
    label: "Skills",
    src: skills,
    alt: "Agent Relay's Skills screen: skills sorted into folders, with one open in the editor.",
    caption: "Every skill in one library, with an editor.",
  },
  {
    value: "machines",
    label: "Computers",
    src: machines,
    alt: "Agent Relay's Machines screen: three computers, each with its agents and instruction files.",
    caption: "Every computer, and whether it's up to date.",
  },
] as const;
type Shot = (typeof SHOTS)[number]["value"];

/** In place of the status, which would only say "none" three times. */
export function NotInstalled({ onAbout }: { onAbout: () => void }) {
  return (
    <section className={styles.panel} aria-labelledby="relay-not-installed">
      <img src={appIcon} alt="" width={48} height={48} />
      <h3 id="relay-not-installed" className={styles.panelTitle}>
        Agent Relay isn't on this computer
      </h3>
      <p>
        You don't need it to use Mythra Code. Your agents already use the skills and instructions
        they find here.
      </p>
      <Button variant="key" onClick={onAbout}>
        What is Agent Relay?
      </Button>
    </section>
  );
}

export function AboutRelay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [shown, setShown] = useState<Shot>("skills");
  const [problem, setProblem] = useState<string>();
  const close = () => {
    setProblem(undefined);
    onClose();
  };
  const get = () => {
    setProblem(undefined);
    openLink({ kind: "url", text: "Agent Relay", target: RELAY_URL }).catch((err: unknown) =>
      setProblem(errorText(err)),
    );
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      wide
      title="What is Agent Relay?"
      description="A desktop app that keeps your agents' skills and instructions in one library, and the same on every computer you use."
      actions={
        <>
          <Button data-autofocus="" onClick={close}>
            Close
          </Button>
          <Button variant="key" onClick={get}>
            Get Agent Relay at mythra.work
          </Button>
        </>
      }
    >
      <figure className={styles.figure}>
        <div className={styles.frame}>
          {SHOTS.map((s) => (
            <img
              key={s.value}
              src={s.src}
              alt={s.alt}
              width={1200}
              height={750}
              data-shown={s.value === shown || undefined}
              aria-hidden={s.value !== shown}
            />
          ))}
        </div>
        <figcaption className={styles.caption}>
          <span>{SHOTS.find((s) => s.value === shown)?.caption}</span>
          <Segmented size="sm" label="Picture" options={SHOTS} value={shown} onChange={setShown} />
        </figcaption>
      </figure>
      <div className={styles.points}>
        <section>
          <h3>With Mythra Code</h3>
          <p>
            Your Claude Code and Codex threads get the same skills and instructions on every
            computer. This page then shows what each agent gets, and Sync now fetches the latest.
          </p>
        </section>
        <section>
          <h3>On its own</h3>
          <p>
            It works with Claude Code and Codex directly, so your skills are there in a terminal
            too. Change one on any computer and the others follow, with a history you can go back
            through.
          </p>
        </section>
      </div>
      <Problem>{problem}</Problem>
    </Dialog>
  );
}
