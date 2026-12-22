/**
 * The fonts Settings › Appearance offers, one list for all three settings (Interface, Chat, Code).
 * Every one ships in the app (src/fonts/, loaded by styles/fonts.css), so a choice looks the same on
 * a computer that doesn't have the font (decisions/0017, decisions 6 and 10). To add one: its
 * files and licence in src/fonts/, its @font-face rules, THIRD_PARTY_FONTS.md, and a line here. The
 * licence must allow bundling, which rules out Segoe UI, Consolas and SF Pro.
 *
 * The key is what is saved; the label is also the CSS family name.
 */
export const FONTS = {
  figtree: { label: "Figtree", kind: "sans-serif" },
  inter: { label: "Inter", kind: "sans-serif" },
  geist: { label: "Geist", kind: "sans-serif" },
  "open-sans": { label: "Open Sans", kind: "sans-serif" },
  "plex-sans": { label: "IBM Plex Sans", kind: "sans-serif" },
  atkinson: { label: "Atkinson Hyperlegible Next", kind: "sans-serif" },
  "source-serif": { label: "Source Serif 4", kind: "serif" },
  literata: { label: "Literata", kind: "serif" },
  "cascadia-mono": { label: "Cascadia Mono", kind: "monospace" },
  "cascadia-code": { label: "Cascadia Code", kind: "monospace" },
  "jetbrains-mono": { label: "JetBrains Mono", kind: "monospace" },
  "fira-code": { label: "Fira Code", kind: "monospace" },
  "geist-mono": { label: "Geist Mono", kind: "monospace" },
  "plex-mono": { label: "IBM Plex Mono", kind: "monospace" },
} as const;

export type FontId = keyof typeof FONTS;
export const FONT_IDS = Object.keys(FONTS) as FontId[];

/** The two with the widest coverage, which stand in for characters the others lack. */
export const SPARE_FONTS: readonly string[] = ["Inter", "Cascadia Mono"];

/**
 * The font-family value for a font. The two bundled fonts with the widest coverage stand in for
 * characters it lacks (arrows, Greek, box drawing): the monospaced one first in code, so a
 * terminal's columns hold. Only a script none of them has reaches a font of the computer's own.
 */
export function fontStack(id: FontId, use: "text" | "code" = "text"): string {
  const { label, kind } = FONTS[id];
  const spare = use === "code" ? SPARE_FONTS.toReversed() : SPARE_FONTS;
  const names = [label, ...spare.filter((name) => name !== label)];
  return `${names.map((name) => `"${name}"`).join(", ")}, ${kind}`;
}

/** Starts loading fonts before anything is drawn in them, in the three weights the app uses. */
export function preloadFonts(ids: Iterable<FontId>): void {
  for (const id of new Set(ids)) {
    for (const weight of [400, 500, 600]) {
      // A font that doesn't load leaves the stack's next one; there is nothing more to do here.
      document.fonts?.load(`${weight} 1em "${FONTS[id].label}"`).catch(() => {});
    }
  }
}
