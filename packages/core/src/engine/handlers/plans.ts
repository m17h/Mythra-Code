// Plans (protocol.md §6 "Plans"): items sent to agents, and ticked after their work landed; the
// work is in src/plans.
import { dispatchPlan } from "../../plans/dispatch.ts";
import { leaveOpen, tickPlan } from "../../plans/tick.ts";
import type { HandlerTable } from "./context.ts";

export const planHandlers: HandlerTable = {
  "plan.dispatch": dispatchPlan,
  "plan.tick": tickPlan,
  "plan.leaveOpen": leaveOpen,
};
