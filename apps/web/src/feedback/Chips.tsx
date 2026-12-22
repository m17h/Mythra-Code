// The passages a message gives feedback on (decisions/0017, 18), as cards: in the composer before
// it's sent, and over your message after. Each says what the passage starts with and which reply it's
// from. Hover or focus shows all of it; a press shows it where the agent wrote it.
import { selectItem } from "@mythra/client";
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
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useSelector } from "../data/hooks.ts";
import { clock, dayKey, localTimeZone, shortDay } from "../locale.ts";
import { readNumber } from "../theme/tokens.ts";
import { Icon } from "../ui/Icon.tsx";
import { usePresence } from "../ui/presence.ts";
import styles from "./feedback.module.css";
import { oneLine } from "./passage.ts";
import { showPassage } from "./reveal.ts";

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
}: {
  threadId: string;
  passages: readonly FeedbackPassage[];
}) {
  return (
    <ul className={styles.sent} aria-label="Feedback on">
      {passages.map((p) => (
        <Chip key={`${p.itemId}:${p.text}`} threadId={threadId} passage={p} />
      ))}
    </ul>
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

/** "Opus 5.5's reply, 2:40 PM"; the day too, when it isn't today's. */
function useSource(threadId: string, itemId: string): string {
  const item = useSelector((s) => selectItem(s, threadId, itemId));
  const binding = useSelector((s) =>
    item?.turnId ? s.entities.turn.get(item.turnId)?.binding : undefined,
  );
  const models = useModels(binding ? [String(binding.provider)] : []);
  if (!item) return "An earlier reply";
  const at = new Date(item.at);
  const zone = localTimeZone();
  const today = dayKey(at, zone) === dayKey(Date.now(), zone);
  const reply = binding
    ? `${agentName(models.get(String(binding.provider)), binding.model)}'s reply`
    : "Reply";
  return `${reply}, ${today ? "" : `${shortDay(at)}, `}${clock(at)}`;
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
