// Ticking an item in the user's plan file, the one write Mythra makes to it (product.md §2.23). The
// dialog shows the exact change before it's made, and anything that isn't what was sent: the same
// one opens from the board and from the Receipt.
import { useRef, useState } from "react";
import { bumpThreads } from "../frame/clock.ts";
import { RemoveLock } from "../git/RemoveLock.tsx";
import land from "../receipt/Land.module.css";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { ItemText } from "./ItemText.tsx";
import { nameOf } from "./names.ts";
import { Patch } from "./Patch.tsx";
import { Reworded } from "./Reworded.tsx";
import styles from "./Tick.module.css";
import { type TickPreview, useTick } from "./useTick.ts";

/** The task that was sent, and what its item is called. */
export interface Ticking {
  taskId: string;
  name: string;
}

export function TickDialog({
  item,
  onClose,
  onSettled,
}: {
  /** Null: closed. A new object each time it opens. */
  item: Ticking | null;
  onClose: () => void;
  /** It was ticked, or left open. */
  onSettled?: () => void;
}) {
  // While it plays its exit, the dialog keeps showing what it closed on; opened again, it looks again.
  const [shown, setShown] = useState({ item, opened: 0 });
  if (item && item !== shown.item) setShown({ item, opened: shown.opened + 1 });
  if (!shown.item) return null;
  return (
    <Ask
      key={shown.opened}
      item={shown.item}
      open={item !== null}
      close={onClose}
      settled={() => {
        onClose();
        bumpThreads();
        onSettled?.();
      }}
    />
  );
}

function Ask({
  item,
  open,
  close,
  settled,
}: {
  item: Ticking;
  open: boolean;
  close: () => void;
  settled: () => void;
}) {
  const t = useTick(item.taskId);
  const p = t.preview;
  const choosing = t.choices.length > 0;
  // Until the first look is back, there's nothing to look at again.
  const again = p ? p.state === "blocked" : !t.loading;
  const words = wording(item.name, p, t.loading);
  // The button that was pressed goes off meanwhile, and "Look again" can come back as the one that
  // ticks, so the focus goes to the safe answer.
  const notNow = useRef<HTMLButtonElement>(null);
  const settle = async (answered: Promise<boolean>) => {
    if (await answered) settled();
    else notNow.current?.focus();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      wide
      title={choosing ? `Which item is ${item.name} now?` : words.title}
      description={choosing ? "Several items could be the one that was sent. Pick it." : words.lead}
      actions={
        <>
          <Button
            variant="ghost"
            className={styles.leave}
            busy={t.busy === "leave"}
            disabled={!t.allowed || t.busy !== null}
            tip="The item stays open in the plan, and you can send it again"
            onClick={() => void settle(t.leaveOpen())}
          >
            Leave it open
          </Button>
          <Button ref={notNow} data-autofocus="" onClick={close}>
            Not now
          </Button>
          {again ? (
            <Button
              busy={t.loading}
              disabled={t.loading || t.busy !== null}
              onClick={() => {
                notNow.current?.focus();
                t.look();
              }}
            >
              Look again
            </Button>
          ) : (
            <Button
              variant="key"
              busy={t.busy === "tick" || !p}
              disabled={!t.allowed || t.busy !== null || t.loading || p?.state === "choose"}
              onClick={() => void settle(t.tick())}
            >
              {p?.state === "ticked"
                ? "Mark it done"
                : `Tick ${p?.item ? nameOf(p.item) : item.name}`}
            </Button>
          )}
        </>
      }
    >
      <div className={styles.body}>
        {choosing && <Choices choices={t.choices} picked={t.picked} pick={t.look} />}
        {choosing && (p?.state === "blocked" || p?.state === "ticked") && (
          <p className={styles.outcome}>
            {words.title}. {words.lead}
          </p>
        )}
        {p?.state === "decision" && (
          <ul className={styles.reasons}>
            {p.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        {p?.state === "decision" && p.was !== null && p.item && (
          <Reworded was={p.was} now={p.item.text} name={nameOf(p.item)} />
        )}
        {p?.patch && <Patch path={p.path} branch={p.branch} patch={p.patch} />}
      </div>
      {t.error && (
        <p className={styles.error} role="alert">
          {t.error}
        </p>
      )}
      {t.locked && <RemoveLock {...t.locked} removed={t.lockRemoved} />}
    </Dialog>
  );
}

function wording(
  name: string,
  p: TickPreview | null,
  looking: boolean,
): { title: string; lead: string } {
  const title = `Tick ${name}?`;
  switch (p?.state) {
    case undefined:
      return {
        title,
        lead: looking ? "Looking at the plan on your branch…" : "Mythra couldn't look at the plan.",
      };
    case "ready":
      return { title, lead: "Its work has landed. This commits one change to the plan: its box." };
    case "ticked":
      return {
        title: `${name} is ticked already`,
        lead: `There's nothing to change in ${p?.path}${p?.branch ? ` on ${p.branch}` : ""}.`,
      };
    case "blocked":
      return { title: `${name} can't be ticked now`, lead: p?.reasons.join(" ") ?? "" };
    default:
      return {
        title,
        lead: "Its work has landed, but look at this before Mythra commits the change:",
      };
  }
}

/** The items that could be the one that was sent. They stay while the picked one's change shows. */
function Choices({
  choices,
  picked,
  pick,
}: {
  choices: TickPreview["choices"];
  picked: string | undefined;
  pick: (key: string) => void;
}) {
  return (
    <fieldset className={`${land.choices} ${styles.choices}`}>
      <legend className={land.srOnly}>The items it could be</legend>
      {choices.map((c) => (
        <label key={c.key} className={land.choice}>
          <input
            type="radio"
            name="plan-item"
            checked={c.key === picked}
            onChange={() => pick(c.key)}
          />
          <span>
            <span className={land.choiceTitle}>
              <ItemText id={c.id} text={c.text} />
            </span>
            <span className={land.choiceHint}>
              line {c.line}
              {c.checked && " · ticked"}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
