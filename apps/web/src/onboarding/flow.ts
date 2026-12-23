// What a step gets from the setup around it (Onboarding.tsx).
import type { OnboardingStep } from "@mythra/protocol";
import { createContext, useContext } from "react";

export interface Flow {
  /** `first`: the first run. Otherwise it was opened again, and nothing is saved. */
  kind: "first" | "setup" | "tour";
  /** On the first run, someone who used Mythra before it had this setup. */
  returning: boolean;
  /** Where a step's buttons go: the bar at the foot, which stays put while steps change. */
  foot: HTMLElement | null;
  next: () => void;
  /** The welcome's scene has played. Until then nothing leaves it or skips it; after that, coming back
   *  doesn't make anyone sit through it again. */
  welcomed: boolean;
  onWelcomed: () => void;
  /** Stops here; the first run can be gone back to. */
  leave: () => void;
  /** Done, for good on the first run, and on to New thread. */
  done: () => void;
}

export const FlowContext = createContext<Flow | null>(null);

export function useFlow(): Flow {
  const flow = useContext(FlowContext);
  if (!flow) throw new Error("Missing onboarding flow");
  return flow;
}

export const STEP_LABEL: Record<OnboardingStep, string> = {
  welcome: "Welcome",
  agents: "Agents",
  github: "GitHub",
  project: "Project",
  look: "Look",
  tour: "Tour",
};
