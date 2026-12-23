import { newValue, useValue } from "../data/value.ts";

/**
 * Whether the palette (Ctrl+K) is open: one flag for the window, so the frame's keys, the sidebar's
 * search button and the palette itself agree. It is a view state, never remembered.
 */
const open = newValue(false);

export const openPalette = () => open.set(true);
export const closePalette = () => open.set(false);
export const togglePalette = () => open.set(!open.get());

export const usePaletteOpen = () => useValue(open);
