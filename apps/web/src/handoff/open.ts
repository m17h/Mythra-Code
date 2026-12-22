// Which thread's Hand off is open. The thread menu and About this thread both open it; one dialog
// (mounted with the thread's toolbar controls) shows it.
import { threadOpener } from "../ui/opener.ts";

const handoff = threadOpener();

export const openHandoff = handoff.open;
export const closeHandoff = handoff.close;
export const useHandoffOpen = handoff.useOpen;
