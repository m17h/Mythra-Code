import { useLayoutEffect } from "react";
import { desktopSession } from "./desktopSession";
import type { ScheduleInputs } from "../lib/engine/automationStore";

export type { SchedulerDeps } from "../lib/engine/scheduler";

// One owner per app realm. An effect remount never creates a second scheduler.
const { scheduler } = desktopSession;

export function useScheduler(deps: ScheduleInputs): void {
  useLayoutEffect(() => scheduler.update(desktopSession.automations.scheduleInputs(deps)));
}
