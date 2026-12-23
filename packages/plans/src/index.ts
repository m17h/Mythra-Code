// @mythra/plans: Markdown plans as items that can be found again after the file was edited (M5).
// Pure functions over a file's text; reading, committing and linking are the engine's.

export { criteriaOf } from "./criteria.ts";
export {
  anchorOf,
  locate,
  placeOf,
  saysSame,
} from "./identity.ts";
export { parsePlan } from "./parse.ts";
export { openWithin, tickItems, tickPatch } from "./tick.ts";
export type { Plan, PlanItem } from "./types.ts";
