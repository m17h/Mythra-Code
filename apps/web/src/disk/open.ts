// Whether Disk space (M4.6) is open. The Inbox's line, Ctrl+K and the warnings before a start all
// open the same dialog, which the frame mounts once.
import { newValue, useValue } from "../data/value.ts";

const open = newValue(false);

export const openDiskSpace = () => open.set(true);
export const closeDiskSpace = () => open.set(false);

export const useDiskSpaceOpen = () => useValue(open);
