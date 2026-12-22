// Which thread's Try another approach is open. The Receipt, the thread menu and About this thread
// open it; one dialog (mounted with the thread's toolbar controls) shows it.
import { threadOpener } from "../ui/opener.ts";

const another = threadOpener();

export const openTryAnother = another.open;
export const closeTryAnother = another.close;
export const useTryAnotherOpen = another.useOpen;
