/**
 * Appearance: the hooks Settings › Appearance (M3.20) writes. Each setting is one attribute on
 * <html>; styles/tokens.css does the rest, so a change is one style recalculation and never animates.
 *
 * Mode "system" removes data-mode and lets CSS follow the OS (color-scheme: light dark), so the first
 * paint is already right with no script. Motion is always resolved to data-motion="full" | "reduced"
 * here, because CSS modules and Web Animations both read it.
 */

export const MODES = ["system", "light", "dark"] as const;
export const THEMES = ["mythra", "warm", "slate", "contrast"] as const;
export const ACCENTS = [
  "orange",
  "amber",
  "teal",
  "blue",
  "violet",
  "magenta",
  "graphite",
] as const;
export const DENSITIES = ["compact", "default", "comfortable"] as const;
export const UI_FONTS = ["segoe-var", "segoe", "bahnschrift"] as const;
export const CODE_FONTS = ["cascadia-mono", "cascadia-code", "consolas", "system"] as const;
export const TEXT_SIZES = [13, 14, 15, 16, 17] as const;
export const MOTIONS = ["system", "full", "reduced"] as const;

export type Mode = (typeof MODES)[number];
export type Theme = (typeof THEMES)[number];
export type Accent = (typeof ACCENTS)[number];
export type Density = (typeof DENSITIES)[number];
export type UiFont = (typeof UI_FONTS)[number];
export type CodeFont = (typeof CODE_FONTS)[number];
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
  uiFont: UiFont;
  codeFont: CodeFont;
  textSize: TextSize;
  motion: MotionPref;
}

export const DEFAULT_APPEARANCE: Appearance = {
  mode: "system",
  theme: "mythra",
  accent: "orange",
  density: "default",
  uiFont: "segoe-var",
  codeFont: "cascadia-mono",
  textSize: 15,
  motion: "system",
};

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";
const DARK_QUERY = "(prefers-color-scheme: dark)";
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

/**
 * Writes the appearance onto <html> (or a preview element) and keeps "system" motion in step with
 * the OS. Returns a cleanup that stops listening. Call it again with new settings to change them.
 */
export function applyAppearance(
  appearance: Appearance,
  el: HTMLElement = document.documentElement,
): () => void {
  setOrRemove(el, "data-mode", appearance.mode === "system" ? null : appearance.mode);
  el.setAttribute("data-theme", appearance.theme);
  applyAccent(el, appearance.accent);
  setOrRemove(el, "data-density", appearance.density === "default" ? null : appearance.density);
  setOrRemove(el, "data-ui-font", appearance.uiFont === "segoe-var" ? null : appearance.uiFont);
  setOrRemove(
    el,
    "data-code-font",
    appearance.codeFont === "cascadia-mono" ? null : appearance.codeFont,
  );
  setOrRemove(
    el,
    "data-text-size",
    appearance.textSize === 15 ? null : String(appearance.textSize),
  );

  if (appearance.motion !== "system") {
    el.setAttribute("data-motion", appearance.motion);
    return () => {};
  }
  const query = matchMedia(REDUCED_QUERY);
  const sync = () => el.setAttribute("data-motion", query.matches ? "reduced" : "full");
  sync();
  query.addEventListener("change", sync);
  return () => query.removeEventListener("change", sync);
}

/** The mode on screen right now, for code that must pick a palette itself (Shiki, chart canvases). */
export function resolvedMode(el: HTMLElement = document.documentElement): "light" | "dark" {
  const forced = el.closest("[data-mode]")?.getAttribute("data-mode");
  if (forced === "light" || forced === "dark") return forced;
  return matchMedia(DARK_QUERY).matches ? "dark" : "light";
}
