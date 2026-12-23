import {
  ACCENTS,
  type Appearance,
  applyAppearance,
  CHAT_FONTS,
  type CustomAccent,
  DEFAULT_APPEARANCE,
  DENSITIES,
  MODES,
  MOTIONS,
  TEXT_SIZES,
  THEMES,
} from "./appearance.ts";
import { FONT_IDS, preloadFonts } from "./fonts.ts";

/**
 * The saved appearance. public/appearance-boot.js reads the same key before the first paint (the
 * desktop CSP allows no inline script), so the saved mode never flashes the other one. Keep the two
 * in step: the boot script only copies mode, theme and a named accent, and this module does the rest.
 */
export const APPEARANCE_KEY = "mythra.appearance.v1";

const pick = <T>(list: readonly T[], v: unknown, fallback: T): T =>
  list.includes(v as T) ? (v as T) : fallback;

const inRange = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;

function parseAccent(v: unknown): Appearance["accent"] {
  // Green took amber's place: amber looked too much like orange (decisions/0019, G12).
  if (v === "amber") return "green";
  if (typeof v === "string") return pick(ACCENTS, v, DEFAULT_APPEARANCE.accent);
  const c = v as Partial<CustomAccent> | null;
  if (
    c &&
    inRange(c.hue, 0, 360) &&
    inRange(c.chroma, 0, 0.37) &&
    inRange(c.light?.graphic, 0, 1) &&
    inRange(c.light?.text, 0, 1) &&
    inRange(c.dark?.graphic, 0, 1) &&
    inRange(c.dark?.text, 0, 1)
  ) {
    return {
      hue: c.hue,
      chroma: c.chroma,
      light: { graphic: c.light.graphic, text: c.light.text },
      dark: { graphic: c.dark.graphic, text: c.dark.text },
    };
  }
  return DEFAULT_APPEARANCE.accent;
}

/**
 * Whatever is stored (an older shape, a hand edit, garbage), the result is a valid Appearance. The
 * "system" that mode, motion and the code font once had becomes the default the same way, and so does
 * a font that is no longer offered (Segoe UI, Bahnschrift, Consolas: they can't be bundled).
 */
export function parseAppearance(raw: string | null): Appearance {
  let v: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) v = parsed as typeof v;
  } catch {
    // fall through to the defaults
  }
  const d = DEFAULT_APPEARANCE;
  return {
    mode: pick(MODES, v.mode, d.mode),
    theme: pick(THEMES, v.theme, d.theme),
    accent: parseAccent(v.accent),
    density: pick(DENSITIES, v.density, d.density),
    uiFont: pick(FONT_IDS, v.uiFont, d.uiFont),
    chatFont: pick(CHAT_FONTS, v.chatFont, d.chatFont),
    codeFont: pick(FONT_IDS, v.codeFont, d.codeFont),
    textSize: pick(TEXT_SIZES, v.textSize, d.textSize),
    motion: pick(MOTIONS, v.motion, d.motion),
  };
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

let current: Appearance = DEFAULT_APPEARANCE;
const listeners = new Set<() => void>();

/** Reads the saved appearance and applies it. main.tsx calls this once, before the first render. */
export function startAppearance(): Appearance {
  current = parseAppearance(storage()?.getItem(APPEARANCE_KEY) ?? null);
  applyAppearance(current);
  const { uiFont, chatFont, codeFont } = current;
  preloadFonts([uiFont, chatFont === "interface" ? uiFont : chatFont, codeFont]);
  return current;
}

export function getAppearance(): Appearance {
  return current;
}

/**
 * Changes, applies and saves the appearance. Settings › Appearance writes it, and so does the
 * palette's switch to light or dark mode.
 */
export function setAppearance(patch: Partial<Appearance>) {
  current = { ...current, ...patch };
  applyAppearance(current);
  try {
    storage()?.setItem(APPEARANCE_KEY, JSON.stringify(current));
  } catch {
    // a full or blocked storage keeps the change for this session only
  }
  for (const l of listeners) l();
}

export function subscribeAppearance(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
