// What an agent gets when an item is sent to it: a title for its thread, and the item as the plan
// has it, with where it belongs and what isn't its job.
import { type PlanItem, placeOf } from "@mythra/plans";
import type { PlanText } from "./files.ts";
import { plain } from "./words.ts";

const TITLE_CHARS = 80;
/** A section's opening paragraph longer than this is prose the agent can read in the plan. */
const INTRO_CHARS = 600;

export function itemTitle(item: PlanItem): string {
  const text = [item.id, plain(item.text)].filter(Boolean).join(" ");
  if (text.length <= TITLE_CHARS) return text;
  const cut = text.slice(0, TITLE_CHARS - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).replace(/[\s,;:(]+$/, "")}…`;
}

export function itemMessage({ path, plan }: PlanText, item: PlanItem, note?: string): string {
  const mark = [
    item.id,
    item.parallel ? "[P]" : null,
    item.tags.length > 0 ? `(${item.tags.join(", ")})` : null,
    item.text,
  ];
  const place = placeOf(plan, item);
  const intro = item.section === null ? "" : (plan.sections[item.section]?.intro ?? "");
  const where = [
    place === "" ? "" : `It's under “${place}”.`,
    intro.length > INTRO_CHARS ? "" : intro,
  ];
  return [
    `Do this item from ${path}:`,
    [mark.filter(Boolean).join(" "), item.body].filter(Boolean).join("\n"),
    where.filter(Boolean).join(" "),
    note?.trim() ?? "",
    "Do only this item: the plan's others are separate tasks. Leave its checkbox alone; Mythra ticks it once this work has landed.",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}
