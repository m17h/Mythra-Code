// The thread's title in the toolbar is a button: one click opens About this thread (screens.md,
// rule 14: details one click away). Its chevron says it opens something.
import { selectThread } from "@mythra/client";
import { useRef, useState } from "react";
import { useSelector } from "../data/hooks.ts";
import { Icon } from "../ui/Icon.tsx";
import { AboutThread } from "./AboutThread.tsx";
import styles from "./about.module.css";
import { Sheet } from "./Sheet.tsx";

export function TitleButton({ threadId }: { threadId: string }) {
  const thread = useSelector((s) => selectThread(s, threadId));
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) opener.current?.focus();
  };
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
        <span className={styles.titleText} data-tip-overflow="">
          {thread?.title ?? ""}
        </span>
        <Icon name="chevron-down" size={12} className={styles.chev} />
      </button>
      <Sheet open={open && !!thread} onClose={close} opener={opener} label="About this thread">
        {thread && <AboutThread thread={thread} close={() => close(false)} />}
      </Sheet>
    </>
  );
}
