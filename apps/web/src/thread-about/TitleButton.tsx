// The thread's title in the toolbar is a button: one click opens About this thread (screens.md,
// rule 14: details one click away). Its chevron says it opens something. Until the thread arrives,
// a bar holds its place (primitives.md › loading), never an empty title with a chevron; a thread
// the engine can't show has no title at all.
import { selectThread } from "@mythra/client";
import { useRef, useState } from "react";
import { Letter } from "../attempts/Letter.tsx";
import { useSelector, useThreadUnavailable } from "../data/hooks.ts";
import { Icon } from "../ui/Icon.tsx";
import { AboutThread } from "./AboutThread.tsx";
import styles from "./about.module.css";
import { Sheet } from "./Sheet.tsx";

export function TitleButton({ threadId }: { threadId: string }) {
  const thread = useSelector((s) => selectThread(s, threadId));
  const unavailable = useThreadUnavailable(threadId);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) opener.current?.focus();
  };
  if (!thread) {
    if (unavailable) return null;
    return (
      <span
        className={styles.titleSkeleton}
        role="status"
        aria-busy="true"
        aria-label="Loading the thread"
      />
    );
  }
  return (
    <>
      <button
        ref={opener}
        type="button"
        className={styles.title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <Letter thread={thread} />
        <span className={styles.titleText} data-tip-overflow="">
          {thread.title}
        </span>
        <Icon name="chevron-down" size={12} className={styles.chev} />
      </button>
      <Sheet open={open} onClose={close} opener={opener} label="About this thread">
        <AboutThread thread={thread} close={() => close(false)} />
      </Sheet>
    </>
  );
}
