// The model picker's keys: ↑/↓ move in the rail or the list (from the search field into the list
// and back), ←/→ cross between the rail, a model and its star, a letter goes to the search field.
// Alt+↑/↓ move a favorite. Esc and Tab are the panel's (ui/Picker).
import type { KeyboardEvent } from "react";

const all = (root: HTMLElement, selector: string) => [
  ...root.querySelectorAll<HTMLElement>(selector),
];

export function onPanesKey(
  event: KeyboardEvent<HTMLElement>,
  on: {
    /** Enter in the search field picks the first result. */
    pickFirst: () => void;
    /** Moves a row of the list. Absent: these rows aren't in an order of the user's. */
    reorder: ((from: number, to: number) => void) | undefined;
  },
): void {
  const root = event.currentTarget;
  const from = event.target as HTMLElement;
  const { key } = event;
  const search = root.querySelector<HTMLInputElement>("[data-mp-search]");
  const go = (el: HTMLElement | null | undefined) => {
    if (!el) return;
    event.preventDefault();
    el.focus();
  };
  const rail = () => root.querySelector<HTMLElement>('[role="tab"][tabindex="0"]');
  const list = () => root.querySelector<HTMLElement>('[data-mp-main][tabindex="0"]');

  if (from === search) {
    if (key === "ArrowDown") go(list());
    else if (key === "ArrowLeft" && !search.value) go(rail());
    else if (key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      on.pickFirst();
    }
    return;
  }
  if (key.length === 1 && /\S/.test(key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
    // Focus moves before the letter lands, so the field gets it.
    search?.focus();
    return;
  }

  const inRail = from.getAttribute("role") === "tab";
  const onStar = from.hasAttribute("data-mp-star");
  const line = all(root, inRail ? '[role="tab"]' : "[data-mp-row]");
  const at = line.findIndex((el) => el.contains(from));
  if (at < 0) return;
  if (event.altKey && (key === "ArrowUp" || key === "ArrowDown")) {
    event.preventDefault();
    // A choice that isn't a model stands above the list, in no order.
    const list = line[at]?.closest("[data-mp-list]");
    const from = [...(list?.children ?? [])].indexOf(line[at] as Element);
    const to = from + (key === "ArrowUp" ? -1 : 1);
    if (list && from >= 0 && list.children[to]) on.reorder?.(from, to);
    return;
  }
  const part = (i: number, name: "main" | "star") =>
    line[i]?.querySelector<HTMLElement>(`[data-mp-${name}]`);
  const move = (i: number) => {
    event.preventDefault();
    const next = line[i];
    if (!next) return;
    if (inRail) {
      // The rail shows a provider as soon as it's reached.
      next.focus();
      next.click();
    } else go((onStar && part(i, "star")) || part(i, "main"));
  };
  switch (key) {
    case "ArrowDown":
      move(at + 1);
      break;
    case "ArrowUp":
      if (at === 0 && !inRail) go(search);
      else move(at - 1);
      break;
    case "Home":
      move(0);
      break;
    case "End":
      move(line.length - 1);
      break;
    case "ArrowRight":
      if (inRail) go(list() ?? search);
      else if (!onStar) go(part(at, "star"));
      break;
    case "ArrowLeft":
      if (!inRail) go(onStar ? part(at, "main") : rail());
      break;
  }
}
