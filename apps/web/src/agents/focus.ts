// The line in the conversation (timeline/AgentsRecord.tsx) opens the Agents panel on the agents it
// counts. The panel otherwise lists only what's at work now, so it keeps the turn asked for until it's
// hidden or you go to another thread.
import { newValue } from "../data/value.ts";
import { useFrame } from "../frame/state.tsx";

/** The last ask, as an object of its own, so asking twice is two asks. */
export interface AgentsAsk {
  threadId: string;
  turnId: string;
}

export const agentsAsk = newValue<AgentsAsk | null>(null);

export function useShowAgents(threadId: string): (turnId: string) => void {
  const frame = useFrame();
  return (turnId) => {
    // Shown first: a hidden panel is inert, and can't take the focus.
    if (frame.layout.agents === "hidden") frame.toggleAgents();
    agentsAsk.set({ threadId, turnId });
  };
}
