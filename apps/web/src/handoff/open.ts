// Which thread's Hand off is open. The thread menu, About this thread and the composer (when the
// user picks another provider's model) open it; one dialog, mounted with the thread's toolbar
// controls, shows it.
import type { BindingInput } from "@mythra/protocol";
import { threadOpener } from "../ui/opener.ts";

const handoff = threadOpener();
let picked: Partial<BindingInput> | undefined;

/** `target`: who the user picked to continue on already. Absent: the dialog suggests one. */
export function openHandoff(threadId: string, target?: Partial<BindingInput>) {
  picked = target;
  handoff.open(threadId);
}
/** Who the open dialog starts on, when its opener knew. */
export const pickedTarget = () => picked;
export const closeHandoff = handoff.close;
export const useHandoffOpen = handoff.useOpen;
