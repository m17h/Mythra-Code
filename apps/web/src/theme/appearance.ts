import { FONT_IDS, type FontId, fontStack } from "./fonts.ts";

/**
 * Appearance: the hooks Settings › Appearance (M3.20) writes. Each setting is one attribute on
 * <html> (a font is one custom property); styles/tokens.css does the rest, so a change is one style
 * recalculation and never animates.
 *
 * Only these settings change how Mythra looks; the OS never does (decisions/0017, decision 6). So
 * there is no "system" value: index.html starts in the default mode, and public/appearance-boot.js
 * puts the saved one in its place before the first paint.
 */

export const MODES = ["light", "dark"] as const;
export const THEMES = ["mythra", "warm", "slate", "contrast"] as const;
export const ACCENTS = [
  "orange",
  "green",
  "teal",
  "blue",
  "violet",
  "magenta",
  "graphite",
] as const;
export const DENSITIES = ["compact", "default", "comfortable"] as const;
/** The conversation follows the interface font until it is given one of its own. */
export const CHAT_FONTS = ["interface", ...FONT_IDS] as const;
export const TEXT_SIZES = [13, 14, 15, 16, 17] as const;
export const MOTIONS = ["full", "reduced"] as const;

export type Mode = (typeof MODES)[number];
export type Theme = (typeof THEMES)[number];
export type Accent = (typeof ACCENTS)[number];
export type Density = (typeof DENSITIES)[number];
export type ChatFont = (typeof CHAT_FONTS)[number];
export type TextSize = (typeof TEXT_SIZES)[number];
export type MotionPref = (typeof MOTIONS)[number];

/**
 * A custom accent is a hue (0–360) and a chroma (0–0.37). M3.20 must check its contrast before
 * offering it (4.5:1 text, 3:1 dots on the sidebar, both modes) and pass the lightnesses that pass.
 */
export interface CustomAccent {
  hue: number;
  chroma: number;
  light: { graphic: number; text: number };
  dark: { graphic: number; text: number };
}

export interface Appearance {
  mode: Mode;
  theme: Theme;
  accent: Accent | CustomAccent;
  density: Density;
  uiFont: FontId;
  /** What you and the agents write in a thread, except code. */
  chatFont: ChatFont;
  codeFont: FontId;
  textSize: TextSize;
  motion: MotionPref;
}

export const DEFAULT_APPEARANCE: Appearance = {
  mode: "light",
  theme: "mythra",
  accent: "orange",
  density: "default",
  // The closest bundled match to Segoe UI Variable, the default until fonts were bundled
  // (docs/design/system/tokens.md › Type).
  uiFont: "figtree",
  chatFont: "interface",
  codeFont: "cascadia-mono",
  textSize: 15,
  motion: "full",
};

const CUSTOM_ACCENT_PROPS = [
  "--accent-h",
  "--accent-c",
  "--accent-l-lt",
  "--accent-tl-lt",
  "--accent-l-dk",
  "--accent-tl-dk",
] as const;

function setOrRemove(el: HTMLElement, name: string, value: string | null) {
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

function applyAccent(el: HTMLElement, accent: Accent | CustomAccent) {
  if (typeof accent === "string") {
    el.setAttribute("data-accent", accent);
    for (const prop of CUSTOM_ACCENT_PROPS) el.style.removeProperty(prop);
    return;
  }
  el.setAttribute("data-accent", "custom");
  const values = [
    accent.hue,
    accent.chroma,
    accent.light.graphic,
    accent.light.text,
    accent.dark.graphic,
    accent.dark.text,
  ];
  CUSTOM_ACCENT_PROPS.forEach((prop, i) => {
    el.style.setProperty(prop, String(values[i]));
  });
}

/** Writes the appearance onto <html> (or a preview element). Call it again to change it. */
export function applyAppearance(
  appearance: Appearance,
  el: HTMLElement = document.documentElement,
): void {
  el.setAttribute("data-mode", appearance.mode);
  el.setAttribute("data-theme", appearance.theme);
  applyAccent(el, appearance.accent);
  setOrRemove(el, "data-density", appearance.density === "default" ? null : appearance.density);
  const { uiFont, chatFont, codeFont } = appearance;
  el.style.setProperty("--font-ui", fontStack(uiFont));
  el.style.setProperty("--font-chat", fontStack(chatFont === "interface" ? uiFont : chatFont));
  el.style.setProperty("--font-mono", fontStack(codeFont, "code"));
  setOrRemove(
    el,
    "data-text-size",
    appearance.textSize === 15 ? null : String(appearance.textSize),
  );
  el.setAttribute("data-motion", appearance.motion);
}

/** The mode on screen right now, for code that must pick a palette itself (Shiki, chart canvases). */
export function resolvedMode(el: HTMLElement = document.documentElement): Mode {
  const mode = el.closest("[data-mode]")?.getAttribute("data-mode");
  return mode === "light" || mode === "dark" ? mode : DEFAULT_APPEARANCE.mode;
}
