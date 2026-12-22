// The pin: "Add to Done when", beside a message of yours, a reply, or a command in the Work log
// (M4.1: pin from any message). It starts the new criterion from what you selected there; without a
// selection, from the paragraph beside it (a reply) or the message when it's short. Nothing is
// pinned until you've seen it in the dialog.
import { type PointerEvent, type RefObject, useRef } from "react";
import { IconButton } from "../ui/Button.tsx";
import { useOffer } from "./data.ts";
import styles from "./doneWhen.module.css";
import { looksLikeCommand } from "./model.ts";
import { askDoneWhen, type Draft } from "./open.ts";

/** The longest text taken whole. A longer one is for you to say in a sentence. */
const WHOLE = 200;
const BLOCKS = "p, li, h3, h4, h5, h6, td, pre";

/** The text selected inside `el`, if any. */
function selectedIn(el: Element | null | undefined): string {
  const sel = window.getSelection();
  if (!el || !sel || sel.isCollapsed || !sel.rangeCount) return "";
  return el.contains(sel.getRangeAt(0).commonAncestorContainer) ? sel.toString().trim() : "";
}

const whole = (text: string): string => {
  const t = text.trim();
  return t.length <= WHOLE && !/\n\s*\n/.test(t) ? t : "";
};

export function PinAction({
  threadId,
  itemId,
  text,
  command,
  from,
  className,
}: {
  threadId: string;
  itemId: string;
  /** The message, when nothing in it is selected. Read when it's pressed. */
  text: () => string;
  /** It's a command that ran. */
  command?: boolean;
  /** Where a selection counts. */
  from: RefObject<HTMLElement | null>;
  className?: string | undefined;
}) {
  const { pins } = useOffer(threadId);
  // Read on the way down: by the time a press is a click, the browser may have let go of it.
  const selected = useRef("");
  if (!pins) return null;
  const press = () => {
    const picked = selected.current || selectedIn(from.current) || whole(text());
    selected.current = "";
    const kind: Draft["kind"] = command || looksLikeCommand(picked) ? "command" : "statement";
    askDoneWhen({ threadId, kind: "add", draft: { kind, text: picked, sourceItemId: itemId } });
  };
  return (
    <IconButton
      icon="pin"
      size="sm"
      label="Add to Done when"
      aria-haspopup="dialog"
      className={className}
      onPointerDown={() => {
        selected.current = selectedIn(from.current);
      }}
      onClick={press}
    />
  );
}

/** A reply's pin follows the pointer down its paragraphs, so it's beside the one you mean. */
export function usePinBeside() {
  const box = useRef<HTMLDivElement>(null);
  const block = useRef<Element | null>(null);
  const onPointerOver = (e: PointerEvent<HTMLDivElement>) => {
    const el = box.current;
    const pin = el?.querySelector<HTMLElement>(`:scope > .${styles.gutter}`);
    const over = (e.target as Element).closest(BLOCKS);
    if (!el || !pin || !over || !el.contains(over) || over === block.current) return;
    block.current = over;
    const top = over.getBoundingClientRect().top - el.getBoundingClientRect().top;
    pin.style.top = `${Math.max(0, Math.round(top))}px`;
  };
  /** The paragraph it's beside, or undefined before the pointer was over one. */
  const beside = () => (block.current?.isConnected ? (block.current.textContent ?? "") : undefined);
  return { box, onPointerOver, beside };
}
