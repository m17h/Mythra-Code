import { useLayoutEffect } from "react";
import { desktopSession } from "./desktopSession";
import type { WorkflowInputs } from "../lib/engine/automationStore";

export { waitForWorkflowTurn } from "../lib/engine/workflowEngine";

const { workflows } = desktopSession;

export function useWorkflowEngine(deps: WorkflowInputs) {
  useLayoutEffect(() => workflows.update(desktopSession.automations.workflowInputs(deps)));
  return workflows.commands;
}
