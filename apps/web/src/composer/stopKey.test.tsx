// @vitest-environment happy-dom
// Ctrl+. stops the agent of the thread on screen only. A pushed sub-agent's thread keeps its parent
// mounted under it (inert, `data-pushed`); when every mounted composer answered the key, Ctrl+. in a
// sub-agent also stopped the parent's turn, and with it every agent it started (keyboard.md › Global:
// "in a sub-agent's thread, that agent only").

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStopKey } from "./stopKey.ts";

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

function Field({ stop }: { stop: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const stopRef = useRef<(() => void) | undefined>(stop);
  useStopKey(field, stopRef);
  return <textarea ref={field} />;
}

it("stops the sub-agent on screen, not the thread mounted under it", () => {
  const parent = vi.fn();
  const agent = vi.fn();
  act(() =>
    root.render(
      <>
        <section data-pushed="">
          <Field stop={parent} />
        </section>
        <section>
          <Field stop={agent} />
        </section>
      </>,
    ),
  );
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ".", ctrlKey: true }));
  });
  expect(agent).toHaveBeenCalledOnce();
  expect(parent).not.toHaveBeenCalled();
});
