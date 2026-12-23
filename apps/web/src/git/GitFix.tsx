// A button under what Git got in the way of, and why the engine refused when it did. One command per
// click, never sent again on its own.
import { CallError } from "@mythra/client";
import { useRef, useState } from "react";
import { Button } from "../ui/Button.tsx";
import styles from "./GitFix.module.css";

export function GitFix({
  label,
  tip,
  allowed,
  call,
}: {
  label: string;
  tip: string;
  allowed: boolean;
  call: () => Promise<void>;
}) {
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const run = async () => {
    if (sent.current) return;
    sent.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await call();
    } catch (err) {
      setRefusal(err instanceof CallError ? err.message : String(err));
    } finally {
      sent.current = false;
      setBusy(false);
    }
  };
  return (
    <span className={styles.row} data-share="skip">
      <Button
        size="sm"
        busy={busy}
        disabled={!allowed || busy}
        tip={tip}
        onClick={() => void run()}
      >
        {label}
      </Button>
      {refusal && (
        <span className={styles.refusal} role="status">
          {refusal}
        </span>
      )}
    </span>
  );
}
