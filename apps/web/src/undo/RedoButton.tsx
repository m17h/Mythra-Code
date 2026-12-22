// Redo on an undo's record (decisions/0010): offered on the thread's last undo, while no turn has
// started since, in the states the engine redoes from. The engine checks again, and refuses once
// the files Redo would put back were edited since; the reason shows beside the button.
import { selectThreadItems } from "@mythra/client";
import { useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import type { ItemOf } from "../timeline/rows.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./undo.module.css";
import { redo } from "./useUndo.ts";

const REDOABLE: ReadonlySet<string> = new Set(["done", "partial", "interrupted"]);

export function RedoButton({ item }: { item: ItemOf<"notice"> }) {
  const client = useClient();
  const allowed = useCanCall("turn.redo");
  const offered = useSelector((s) => {
    if (!item.undo || !REDOABLE.has(item.undo.state)) return false;
    const { items } = selectThreadItems(s, item.threadId);
    for (let i = items.length - 1; i >= 0; i--) {
      const x = items[i];
      if (x?.type === "notice" && x.notice === "undo") {
        if (x.id !== item.id) return false;
        break;
      }
    }
    for (const t of s.entities.turn.values()) {
      if (t.threadId === item.threadId && t.createdAt > item.at) return false;
    }
    return true;
  });
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!allowed || !offered) return null;
  const run = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(await redo(client, item.threadId, item.id));
    setBusy(false);
    lock.current = false;
  };
  return (
    <>
      {error && (
        <span className={styles.redoError} role="status" data-share="skip">
          {error}
        </span>
      )}
      <Button size="sm" variant="ghost" busy={busy} data-share="skip" onClick={() => void run()}>
        Redo
      </Button>
    </>
  );
}
