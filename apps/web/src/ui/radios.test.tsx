// @vitest-environment happy-dom
// A project's choice cards ignored the arrow keys. They save over the wire, and a card that turns
// disabled meanwhile drops the focus, so the second arrow key would go nowhere.
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Cards } from "../project/parts.tsx";

const OPTIONS = ["a", "b", "c"].map((value) => ({ value, title: value, desc: "" }));

it("chooses a project's cards with the arrow keys, with nothing chosen yet and while one is saved", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const chosen: string[] = [];
  let saved = () => {};
  function Project() {
    const [value, setValue] = useState<string>();
    const [saving, setSaving] = useState(false);
    const onChange = (v: string) => {
      chosen.push(v);
      setSaving(true);
      saved = () => {
        setValue(v);
        setSaving(false);
      };
    };
    return <Cards label="Preset" {...{ options: OPTIONS, value, onChange }} disabled={saving} />;
  }
  await act(async () => root.render(<Project />));
  const press = (key: string) =>
    act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  host.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  await press("ArrowDown");
  await press("ArrowDown");
  expect(chosen).toEqual(["b"]);
  await act(async () => saved());
  await press("ArrowRight");
  await act(async () => saved());
  await press("ArrowRight");
  await act(async () => saved());
  expect(chosen).toEqual(["b", "c", "a"]);
  expect(document.activeElement?.textContent).toBe("a");
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
