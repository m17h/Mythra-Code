// @mythra/plans: Markdown plans as items that can be found again after the file was edited (M5).
// Pure functions over a file's text; reading, committing and linking are the engine's.

export const packageName = "@mythra/plans";

export { criteriaOf } from "./criteria.ts";
export {
  anchorOf,
  type Located,
  locate,
  type PlanAnchor,
  placeOf,
  saysSame,
} from "./identity.ts";
export { parsePlan } from "./parse.ts";
export { openWithin, tickItems, tickPatch } from "./tick.ts";
export type { Plan, PlanItem, PlanSection } from "./types.ts";
