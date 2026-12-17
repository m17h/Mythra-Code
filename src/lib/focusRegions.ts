import { reachableFocusables } from "../hooks/useModalFocus";

/**
 * F6 / Shift+F6 move focus between the window's regions (01 P18), in reading
 * order: sidebar, stage header, conversation, composer, Tools. A region marks
 * itself with data-region; the class names cover panes drawn elsewhere (the
 * remote stage, the Tools dock) without touching their markup.
 */
const REGIONS: ReadonlyArray<{ name: string; selector: string; prefer?: string }> = [
  { name: "sidebar", selector: "[data-region='sidebar'], .sidebar",
    prefer: ".thread-card[aria-current='page'], .thread-row-wrap.active > .thread-card, .workspace-row[aria-current='page'], .new-thread-button" },
  { name: "stage-header", selector: "[data-region='stage-header']" },
  // The transcript scroller itself, never its first link: that would scroll
  // the conversation back to its oldest message.
  { name: "conversation", selector: "[data-region='conversation'], .conversation", prefer: ".timeline[tabindex]" },
  { name: "composer", selector: "[data-region='composer'], .composer-zone", prefer: "textarea" },
  { name: "tools", selector: "[data-region='tools'], .studio-dock.open", prefer: "[role='tab'][aria-selected='true']" },
];

function shown(element: HTMLElement): boolean {
  if (element.closest("[inert], [hidden], [aria-hidden='true'], [data-covered]")) return false;
  if (element.matches(".closed")) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

type FoundRegion = { name: string; element: HTMLElement; prefer?: string };

/** The regions on screen now, one element each, in reading order. */
function visibleRegions(): FoundRegion[] {
  const found: FoundRegion[] = [];
  for (const region of REGIONS) {
    const element = Array.from(document.querySelectorAll<HTMLElement>(region.selector)).find(shown);
    if (element && !found.some((entry) => entry.element === element || entry.element.contains(element))) {
      found.push({ name: region.name, element, prefer: region.prefer });
    }
  }
  return found;
}

/** Moves focus to the next (or previous) region. Returns false when there is nowhere to go. */
export function cycleFocusRegion(direction: 1 | -1): boolean {
  const regions = visibleRegions();
  if (!regions.length) return false;
  const active = document.activeElement;
  const current = active instanceof Node ? regions.findIndex((entry) => entry.element.contains(active)) : -1;
  for (let step = 1; step <= regions.length; step++) {
    const index = current < 0
      ? (direction > 0 ? step - 1 : regions.length - step)
      : (current + direction * step + regions.length * step) % regions.length;
    const { name, element, prefer } = regions[index];
    const reachable = reachableFocusables(element);
    const target = (prefer ? reachable.find((item) => item.matches(prefer)) : undefined) ?? reachable[0];
    if (target) {
      target.focus({ preventScroll: name === "conversation" });
      return true;
    }
    // A region with nothing to tab to (a transcript with no links yet) still
    // takes focus, so arrow keys and screen readers land in it.
    if (element.hasAttribute("tabindex")) {
      element.focus();
      return true;
    }
  }
  return false;
}
