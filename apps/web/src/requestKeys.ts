// Ctrl+Enter and Ctrl+Backspace on a thread (keyboard.md › Global): allow once, or deny, the request
// in front of you, wherever focus is; on a question, the next one (or send) and skip, and 1 to 9 pick
// an option. The composer answers Ctrl+Enter itself (with text it steers),
// and in any other field both keys stay the field's own. Only a card on screen answers: not one
// under a pushed sub-agent (its thread stays mounted), a layer or the palette (both make it inert).
// A card has to be in front for a moment before a key answers it, as in the Inbox (inbox/view.ts):
// two quick presses answer one request, never a second one the user hasn't read.
import type { EntityOf } from "@mythra/client";
import type { RequestAnswer } from "@mythra/protocol";
import { type RefObject, useEffect, useRef } from "react";
import { allowOnceAnswer } from "./data/requests.ts";
import { matches, typingTarget } from "./ui/keys.ts";

interface Keys {
  allow?: (() => unknown) | undefined;
  deny?: (() => unknown) | undefined;
}

/** How long a card is in front before a key answers it (the Inbox's SEEN_MS). */
export const SEEN_MS = 500;

const cards = new Map<HTMLElement, { keys: RefObject<Keys>; since: number }>();
/** The card a key answered last, and when. */
let last: { el: HTMLElement | null; at: number } = { el: null, at: Number.NEGATIVE_INFINITY };

const before = (a: HTMLElement, b: HTMLElement) =>
  a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;

/** The first card on screen, top to bottom, that offers this answer. */
function inFront(kind: keyof Keys): { el: HTMLElement; answer: () => unknown } | undefined {
  for (const el of [...cards.keys()].sort(before)) {
    if (!el.isConnected || el.closest("[inert], [data-pushed]")) continue;
    const answer = cards.get(el)?.keys.current[kind];
    if (answer) return { el, answer };
  }
  return undefined;
}

/** A card that just appeared, or just moved in front because the one above was answered, waits. */
function seen(el: HTMLElement, now: number): boolean {
  const since = cards.get(el)?.since ?? now;
  if (now - since < SEEN_MS) return false;
  return last.el === el || now - last.at >= SEEN_MS;
}

/** 1 to 9: the option with that number on the first card, when that card is a question. */
function pick(e: KeyboardEvent): boolean {
  if (!/^[1-9]$/.test(e.key) || e.ctrlKey || e.altKey || e.metaKey) return false;
  const front = [...cards.keys()]
    .sort(before)
    .find((el) => el.isConnected && !el.closest("[inert], [data-pushed]"));
  const option = front?.querySelector<HTMLInputElement>(`[data-pick="${e.key}"]:enabled`);
  if (!option || e.repeat) return false;
  // With focus on it, Enter goes on from there.
  option.focus();
  option.click();
  return true;
}

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || typingTarget(e.target)) return;
  if (pick(e)) return e.preventDefault();
  const kind = matches(e, "Ctrl+Enter") ? "allow" : matches(e, "Ctrl+Backspace") ? "deny" : null;
  const front = kind && inFront(kind);
  if (!front) return;
  e.preventDefault();
  // A held key never answers two requests: the next one has to be read first.
  const now = performance.now();
  if (e.repeat || !seen(front.el, now)) return;
  last = { el: front.el, at: now };
  void front.answer();
}

function sameAnswer(choiceId: string, answer: RequestAnswer): boolean {
  if (answer.kind === "approval") return choiceId === answer.optionId;
  if (answer.kind === "childLaunch" || answer.kind === "runControl")
    return choiceId === (answer.approve ? "Approve" : "Deny");
  return false;
}

/** A request card offers its allow-once and its Deny to the keys while it can be answered. */
export function useRequestKeys(
  card: RefObject<HTMLElement | null>,
  request: EntityOf<"request">,
  choices: readonly { id: string; label: string; choose: () => unknown }[],
  disabled: boolean,
  /** What the keys do on a question, which has nothing to allow or deny. */
  question: Keys | null = null,
) {
  const once = allowOnceAnswer(request);
  const kindOf = (id: string) => request.options.find((o) => o.id === id)?.kind;
  const keys = useRef<Keys>({});
  keys.current = disabled
    ? {}
    : (question ?? {
        allow: once && choices.find((c) => sameAnswer(c.id, once))?.choose,
        deny: choices.find((c) => c.label === "Deny" || kindOf(c.id) === "deny")?.choose,
      });
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    if (!cards.size) document.addEventListener("keydown", onKey);
    cards.set(el, { keys, since: performance.now() });
    return () => {
      cards.delete(el);
      if (last.el === el) last = { el: null, at: last.at };
      if (!cards.size) document.removeEventListener("keydown", onKey);
    };
  }, [card]);
}
