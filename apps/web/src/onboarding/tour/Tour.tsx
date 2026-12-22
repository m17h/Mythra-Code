// How to work in Mythra Code: six things, each a line or two beside a small picture of it. The list
// says what's coming and lets the user jump; Enter or the arrows go through it.
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { userProjects } from "../../data/chats.ts";
import { useProjects } from "../../data/hooks.ts";
import { flip } from "../../frame/flip.ts";
import { Button, Kbd } from "../../ui/Button.tsx";
import { useFlow } from "../flow.ts";
import { Actions } from "../parts.tsx";
import { Access, Feedback, Inbox, Land, Start, Subagents } from "./Scenes.tsx";
import styles from "./Tour.module.css";

interface Stop {
  id: string;
  title: string;
  text: string;
  keys?: string;
  Scene: () => ReactNode;
}

const STOPS: readonly [Stop, ...Stop[]] = [
  {
    id: "start",
    title: "Start a thread",
    text: "Say what you want, the way you'd tell a colleague, and pick the model that does it. Star the ones you like: the top one is your default.",
    keys: "Ctrl+N",
    Scene: Start,
  },
  {
    id: "access",
    title: "Decide what it may do",
    text: "On Ask first, the agent checks with you before it edits a file or runs a command that could change something. Give it more room when you trust it.",
    Scene: Access,
  },
  {
    id: "agents",
    title: "Let agents share the work",
    text: "An agent can hand parts of a job to other agents, on other models too. Follow them in the Agents panel, and open one to see what it's doing.",
    keys: "Ctrl+Shift+A",
    Scene: Subagents,
  },
  {
    id: "feedback",
    title: "Point at what you mean",
    text: "Select any part of an answer and press Feedback. It goes along with your next message, so there's no guessing what “that” is.",
    keys: "Ctrl+Shift+F",
    Scene: Feedback,
  },
  {
    id: "land",
    title: "Keep it, then land it",
    text: "In a Git project each thread works on its own copy. Keep saves the work as a commit. Land runs your checks and puts it in your project.",
    Scene: Land,
  },
  {
    id: "inbox",
    title: "Come back to the Inbox",
    text: "Questions, approvals and finished work wait for you in one place. Start something, look away, and pick it up from here.",
    keys: "Ctrl+1",
    Scene: Inbox,
  },
];

export function Tour({ current }: { current: boolean }) {
  const { kind, returning, done } = useFlow();
  const { projects } = useProjects();
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const stop = STOPS[at] ?? STOPS[0];
  const last = at === STOPS.length - 1;

  const show = (i: number) => {
    if (i < 0 || i >= STOPS.length || i === at) return;
    if (list.current) flip(list.current, () => flushSync(() => setAt(i)));
    else setAt(i);
  };
  const step = useRef((_: number) => {});
  step.current = (by) => current && show(at + by);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!by) return;
      e.preventDefault();
      step.current(by);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // With focus on one of the names, the arrows take it along.
  const onArrow = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    show(at + by);
    e.currentTarget.querySelectorAll("button")[at + by]?.focus();
  };

  const finish =
    kind === "tour" ? "Done" : returning ? "Start working" : "Start your first thread";
  const hasProject = userProjects(projects).length > 0;
  return (
    <div className={styles.tour}>
      <div className={styles.text}>
        <h1 className={styles.title} tabIndex={-1} data-step-title="">
          How it works
        </h1>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between its buttons */}
        <div ref={list} className={styles.list} onKeyDown={onArrow}>
          {STOPS.map((s, i) => (
            <div key={s.id} className={styles.stop} data-flip="">
              <button
                type="button"
                className={styles.name}
                aria-current={i === at ? "true" : undefined}
                onClick={() => show(i)}
              >
                {s.title}
              </button>
              {i === at && (
                <div className={styles.about}>
                  <p>{s.text}</p>
                  {s.keys && <Kbd keys={s.keys} />}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      <div key={stop.id} className={styles.picture} aria-hidden="true" inert>
        <stop.Scene />
      </div>
      <Actions current={current} skip={last ? undefined : { label: "Skip the tour", run: done }}>
        <Button
          variant="key"
          size="lg"
          data-primary=""
          onClick={() => (last ? done() : show(at + 1))}
        >
          {last ? (hasProject || kind === "tour" ? finish : "Open Mythra Code") : "Next"}
        </Button>
      </Actions>
    </div>
  );
}
