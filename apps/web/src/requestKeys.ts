// Ctrl+Enter and Ctrl+Backspace on a thread (keyboard.md › Global): allow once, or deny, the request
// in front of you, wherever focus is. The composer answers Ctrl+Enter itself (with text it steers),
// and in any other field both keys stay the field's own. Only a card on screen answers: not one
// under a pushed sub-agent (its thread stays mounted), a layer or the palette (both make it inert).
import type { EntityOf } from "@mythra/client";
import type { RequestAnswer } from "@mythra/protocol";
import { type RefObject, useEffect, useRef } from "react";
import { allowOnceAnswer } from "./data/requests.ts";
import { matches, typingTarget } from "./ui/keys.ts";

interface Keys {
  allow?: (() => unknown) | undefined;
  deny?: (() => unknown) | undefined;
}

const cards = new Map<HTMLElement, RefObject<Keys>>();

const before = (a: HTMLElement, b: HTMLElement) =>
  a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;

/** The first card on screen, top to bottom, that offers this answer. */
export function inFront(kind: keyof Keys): (() => unknown) | undefined {
  for (const el of [...cards.keys()].sort(before)) {
    if (!el.isConnected || el.closest("[inert], [data-pushed]")) continue;
    const answer = cards.get(el)?.current[kind];
    if (answer) return answer;
  }
  return undefined;
}

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || typingTarget(e.target)) return;
  const kind = matches(e, "Ctrl+Enter") ? "allow" : matches(e, "Ctrl+Backspace") ? "deny" : null;
  const answer = kind && inFront(kind);
  if (!answer) return;
  e.preventDefault();
  // A held key never answers two requests: the next one has to be read first.
  if (!e.repeat) void answer();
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
) {
  const once = allowOnceAnswer(request);
  const kindOf = (id: string) => request.options.find((o) => o.id === id)?.kind;
  const keys = useRef<Keys>({});
  keys.current = disabled
    ? {}
    : {
        allow: once && choices.find((c) => sameAnswer(c.id, once))?.choose,
        deny: choices.find((c) => c.label === "Deny" || kindOf(c.id) === "deny")?.choose,
      };
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    if (!cards.size) document.addEventListener("keydown", onKey);
    cards.set(el, keys);
    return () => {
      cards.delete(el);
      if (!cards.size) document.removeEventListener("keydown", onKey);
    };
  }, [card]);
}
