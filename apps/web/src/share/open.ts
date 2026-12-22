// Which thread's Share dialog is open. The toolbar, the thread's ⋯ menu and the palette open it; one
// dialog (mounted with the thread's toolbar controls) shows it.
import { threadOpener } from "../ui/opener.ts";

const share = threadOpener();

export const openShare = share.open;
export const closeShare = share.close;
export const useShareOpen = share.useOpen;
