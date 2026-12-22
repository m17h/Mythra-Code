// What an item asks for, as separate statements to check a result against (M5.2): the start of a
// task's done criteria. Its open sub-items when it has any, else what its sentence lists.
import type { Plan, PlanItem } from "./types.ts";

/** More parts than this and the item reads better whole. */
const MOST = 8;
/** A full stop after one of these doesn't end a sentence. */
const SHORT = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|approx|no)$/i;

export function criteriaOf(plan: Plan, item: PlanItem): string[] {
  const at = plan.items.indexOf(item);
  const subs = plan.items.filter((i) => i.parent === at && !i.checked);
  if (subs.length > 0) return subs.map((i) => sentence([...i.tags, i.text].join(": ")));
  const parts = clauses(item.text).map(sentence);
  if (parts.length > 0 && parts.length <= MOST) return parts;
  return item.text === "" ? [] : [item.text];
}

/** Splits at semicolons and sentence ends, but not inside brackets or code. */
function clauses(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let code = false;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "`") code = !code;
    if (code) continue;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth = Math.max(0, depth - 1);
    if (depth > 0) continue;
    const ends =
      ".!?".includes(c) &&
      /^\s+[\p{Lu}`"'(]/u.test(text.slice(i + 1)) &&
      !SHORT.test(text.slice(from, i));
    if (c !== ";" && !ends) continue;
    parts.push(text.slice(from, i));
    from = i + 1;
  }
  parts.push(text.slice(from));
  return parts.map((p) => p.trim()).filter((p) => p !== "");
}

function sentence(text: string): string {
  const said = text.replace(/[.;\s]+$/, "");
  return said.charAt(0).toUpperCase() + said.slice(1);
}
