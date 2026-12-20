import { useProjectNav } from "../project/nav.ts";

/**
 * Add project opens the project setup layer (M3.16, src/project/SetupLayer.tsx): the folder, then
 * instructions, agents, checks and Run, and skills, each skippable. `dialog` stays for the callers
 * that render it; the layer is mounted once by the frame.
 */
export function useAddProject() {
  const nav = useProjectNav();
  return { open: () => nav.openSetup("new"), dialog: null };
}
