import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import styles from "./EngineBanner.module.css";
import { type LastWork, stillGoing, stopLastEngine } from "./engineWait.ts";

/**
 * Asks once before the last session's agents and commands are stopped. Open while there's `work` to
 * stop: it closes when the shell says that they're being stopped, or that they ended by themselves.
 */
export function StopLastWork({ work, onClose }: { work: LastWork | null; onClose: () => void }) {
  const open = work !== null;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Its words stay while it plays its exit.
  const shown = useRef(work);
  if (work) shown.current = work;

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    setBusy(false);
    setFailed(false);
    return () => close.current();
  }, [open]);

  const stop = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await stopLastEngine();
    } catch {
      setBusy(false);
      setFailed(true);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      alert
      title="Stop the last session's work?"
      description={`${stillGoing(shown.current?.activeWork ?? 0)} still going. Stopping keeps their work so far, and the agents show as interrupted. Then the app continues.`}
      actions={
        <>
          <Button data-autofocus="" onClick={onClose}>
            Keep waiting
          </Button>
          <Button negative busy={busy} disabled={busy} onClick={() => void stop()}>
            Stop them
          </Button>
        </>
      }
    >
      {failed && (
        <p className={styles.error} role="alert">
          Couldn't reach the last session's engine, so nothing was stopped. Try again.
        </p>
      )}
    </Dialog>
  );
}
