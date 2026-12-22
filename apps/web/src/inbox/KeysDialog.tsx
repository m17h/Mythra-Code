// The Inbox's shortcuts (? on the page): the same table Settings › Keyboard lists.
import { Button, Kbd } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import styles from "./Flow.module.css";
import { INBOX_KEYS } from "./keys.ts";

export function KeysDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title="Inbox shortcuts"
      description="They act on the selected item, and never while you're typing in a field or a terminal. ⋯ on an item has the same actions."
      actions={
        <Button data-autofocus="" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className={styles.groups}>
        {INBOX_KEYS.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h3 className={styles.groupTitle}>{g.title}</h3>
            {g.keys.map(([does, ...keys]) => (
              <div key={does} className={styles.keyRow}>
                <span>{does}</span>
                <span className={styles.caps}>
                  {keys.map((k) => (
                    <Kbd key={k} keys={k} />
                  ))}
                </span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
