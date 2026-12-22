// The passages a message gives feedback on (decisions/0017, 18), as cards: in the composer before
// it's sent, and over your message after. Each says what the passage starts with and which reply it's
// from. Hover or focus shows all of it; a press shows it where the agent wrote it.
import type { FeedbackPassage } from "@mythra/protocol";
import {
  type FocusEvent,
  type KeyboardEvent,
  type Ref,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { readNumber } from "../theme/tokens.ts";
import { Icon } from "../ui/Icon.tsx";
import { usePresence } from "../ui/presence.ts";
import styles from "./feedback.module.css";
import { oneLine } from "./passage.ts";
import { showPassage } from "./reveal.ts";
import { useSource } from "./source.ts";

/** In the composer, over the field. */
export function PassageChips({
  threadId,
  passages,
  remove,
  ref,
}: {
  threadId: string;
  passages: readonly FeedbackPassage[];
  remove: (passage: FeedbackPassage) => void;
  ref?: Ref<HTMLUListElement>;
}) {
  if (!passages.length) return null;
  return (
    <ul ref={ref} className={styles.chips} aria-label="Passages you're giving feedback on">
      {passages.map((p) => (
        <Chip key={`${p.itemId}:${p.text}`} threadId={threadId} passage={p} remove={remove} />
      ))}
    </ul>
  );
}

/** Over your own message, once sent. */
export function SentPassages({
  threadId,
  passages,
  saved,
}: {
  threadId: string;
  passages: readonly FeedbackPassage[];
  /** On a shared page (share/), where nothing hovers or scrolls to a reply. */
  saved: boolean;
}) {
  const Card = saved ? SavedChip : Chip;
  return (
    <ul className={styles.sent} aria-label="Feedback on">
      {passages.map((p) => (
        <Card key={`${p.itemId}:${p.text}`} threadId={threadId} passage={p} />
      ))}
    </ul>
  );
}

/**
 * The card on a shared page: a fold that opens without a script. The passage is in it once, whole, and
 * CSS cuts it to a line while it's closed: a key cut in half by hand would get past the redaction.
 */
function SavedChip({ threadId, passage }: { threadId: string; passage: FeedbackPassage }) {
  const from = useSource(threadId, passage.itemId);
  return (
    <li className={styles.chip}>
      <details className={styles.saved}>
        <summary className={styles.open}>
          <span className={styles.mark}>
            <Icon name="quote" size={14} />
          </span>
          <span className={styles.lines}>
            <span className={styles.excerpt}>{passage.text}</span>
            <span className={styles.from}>{from}</span>
          </span>
          <Icon name="chevron-right" size={12} className={styles.chev} />
        </summary>
      </details>
    </li>
  );
}

function Chip({
  threadId,
  passage,
  remove,
}: {
  threadId: string;
  passage: FeedbackPassage;
  remove?: (passage: FeedbackPassage) => void;
}) {
  const from = useSource(threadId, passage.itemId);
  const line = oneLine(passage.text);
  const anchor = useRef<HTMLButtonElement>(null);
  const cardId = useId();
  const card = useHoverCard();
  return (
    <li className={styles.chip}>
      <button
        ref={anchor}
        type="button"
        className={styles.open}
        aria-label={`Show in the conversation: “${line}”, ${from}`}
        aria-describedby={card.open ? cardId : undefined}
        {...card.anchor}
        onClick={() => {
          card.close();
          showPassage(threadId, passage);
        }}
      >
        <span className={styles.mark}>
          <Icon name="quote" size={14} />
        </span>
        <span className={styles.lines}>
          <span className={styles.excerpt}>{line}</span>
          <span className={styles.from}>{from}</span>
        </span>
      </button>
      {remove && (
        <button
          type="button"
          className={styles.x}
          aria-label={`Remove “${line.slice(0, 60)}”`}
          data-tip="Remove"
          onClick={() => remove(passage)}
        >
          <Icon name="x" size={12} />
        </button>
      )}
      <PassageCard id={cardId} card={card} anchor={anchor} from={from} text={passage.text} />
    </li>
  );
}

type HoverCard = ReturnType<typeof useHoverCard>;

/** Opens after the tooltip delay on hover, at once on keyboard focus; stays while you're on it. */
function useHoverCard() {
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const after = (ms: number, next: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(next), ms);
  };
  const close = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
  };
  const leave = () => after(readNumber("dur-exit"), false);
  return {
    open,
    close,
    anchor: {
      onPointerEnter: () => after(readNumber("tip-delay"), true),
      onPointerLeave: leave,
      onFocus: (e: FocusEvent) => e.target.matches(":focus-visible") && setOpen(true),
      onBlur: close,
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key !== "Escape" || !open) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      },
    },
    card: { onPointerEnter: () => after(0, true), onPointerLeave: leave },
  };
}

const EDGE = 8;

/** The whole passage, over its chip (or under it, where there's more room). */
function PassageCard({
  id,
  card,
  anchor,
  from,
  text,
}: {
  id: string;
  card: HoverCard;
  anchor: RefObject<HTMLElement | null>;
  from: string;
  text: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { mounted, state } = usePresence(card.open);
  const close = useRef(card.close);
  close.current = card.close;
  useLayoutEffect(() => {
    const el = box.current;
    const a = anchor.current?.getBoundingClientRect();
    if (!mounted || !el || !a) return;
    const above = a.top - 2 * EDGE;
    const below = window.innerHeight - a.bottom - 2 * EDGE;
    const up = above >= Math.min(el.offsetHeight, below) || above >= below;
    el.style.maxHeight = `min(40vh, ${Math.floor(up ? above : below)}px)`;
    const top = up ? a.top - EDGE - el.offsetHeight : a.bottom + EDGE;
    const left = Math.max(EDGE, Math.min(a.left, window.innerWidth - EDGE - el.offsetWidth));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.dataset.side = up ? "above" : "below";
  }, [mounted, anchor]);
  // Whatever it hangs on scrolled away under it.
  useEffect(() => {
    if (!card.open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close.current();
    };
    document.addEventListener("scroll", away, true);
    return () => document.removeEventListener("scroll", away, true);
  }, [card.open]);
  if (!mounted) return null;
  return createPortal(
    <div ref={box} id={id} role="tooltip" className={styles.card} data-state={state} {...card.card}>
      <p className={styles.cardText}>{text}</p>
      <p className={styles.cardFrom}>{from}</p>
    </div>,
    document.body,
  );
}
