// @vitest-environment happy-dom
// Ctrl+Backspace denies and Ctrl+Enter allows the request in front of you on a thread, never one
// you can't see: a thread under a pushed sub-agent stays mounted (`data-pushed`), and a layer makes
// what's under it inert. In a field both keys stay the field's (Ctrl+Backspace deletes a word).

import { makeRequest } from "@mythra/client/test-support";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRequestKeys } from "./requestKeys.ts";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

interface Answers {
  allow: () => void;
  deny: () => void;
}

const answers = (): Answers => ({ allow: vi.fn(), deny: vi.fn() });

function Card({ id, answer }: { id: string; answer: Answers }) {
  const el = useRef<HTMLFieldSetElement>(null);
  const choices = [
    { id: "allow", label: "Allow", choose: answer.allow },
    { id: "deny", label: "Deny", choose: answer.deny },
  ];
  useRequestKeys(el, makeRequest({ id, threadId: "thr_A" }), choices, false);
  return <fieldset ref={el} />;
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, ...init }),
    );
  });
}

it("answers the request on screen only, and not from a field", () => {
  const pushed = answers();
  const layered = answers();
  const shown = answers();
  act(() =>
    root.render(
      <>
        <section data-pushed="">
          <Card id="req_A" answer={pushed} />
        </section>
        <section inert>
          <Card id="req_B" answer={layered} />
        </section>
        <section>
          <Card id="req_C" answer={shown} />
          <textarea />
        </section>
      </>,
    ),
  );

  const field = host.querySelector("textarea") as HTMLTextAreaElement;
  press(field, "Backspace");
  press(field, "Enter");
  expect(shown.deny).not.toHaveBeenCalled();
  expect(shown.allow).not.toHaveBeenCalled();

  press(document.body, "Backspace", { repeat: true });
  expect(shown.deny).not.toHaveBeenCalled();

  press(document.body, "Backspace");
  expect(shown.deny).toHaveBeenCalledOnce();
  press(document.body, "Enter");
  expect(shown.allow).toHaveBeenCalledOnce();
  for (const hidden of [pushed, layered]) {
    expect(hidden.deny).not.toHaveBeenCalled();
    expect(hidden.allow).not.toHaveBeenCalled();
  }
});
