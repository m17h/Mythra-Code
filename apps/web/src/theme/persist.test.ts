import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE } from "./appearance.ts";
import { FONT_IDS } from "./fonts.ts";
import { parseAppearance } from "./persist.ts";

// A bad saved value must never leave <html> with an attribute the tokens don't know (an unstyled,
// unreadable app on every start); it falls back field by field instead.
describe("parseAppearance", () => {
  it("restores what was saved", () => {
    const saved = { ...DEFAULT_APPEARANCE, mode: "dark", accent: "teal", textSize: 17 };
    expect(parseAppearance(JSON.stringify(saved))).toEqual(saved);
  });

  it("falls back per field on unknown values, and on garbage", () => {
    const got = parseAppearance(JSON.stringify({ mode: "dim", accent: "teal", textSize: "17" }));
    expect(got).toEqual({ ...DEFAULT_APPEARANCE, accent: "teal" });
    expect(parseAppearance("{not json")).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance("[1]")).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
  });

  // Until 2.0.0-alpha.1 three settings could follow the OS, and "system" was the default for two.
  it('turns a saved "system" into the default and keeps the rest', () => {
    const old = { mode: "system", motion: "system", codeFont: "system", theme: "slate" };
    expect(parseAppearance(JSON.stringify(old))).toEqual({
      ...DEFAULT_APPEARANCE,
      theme: "slate",
    });
  });

  it("moves a saved amber accent to green, which took its place", () => {
    const old = { ...DEFAULT_APPEARANCE, mode: "dark", accent: "amber" };
    expect(parseAppearance(JSON.stringify(old))).toEqual({ ...old, accent: "green" });
  });

  // The fonts offered before they were bundled can't ship with the app.
  it("turns a font no longer offered into the default and keeps the rest", () => {
    const old = { uiFont: "bahnschrift", codeFont: "consolas", mode: "dark", textSize: 16 };
    const kept = { ...DEFAULT_APPEARANCE, mode: "dark", textSize: 16 };
    expect(parseAppearance(JSON.stringify(old))).toEqual(kept);
    const code = { ...old, uiFont: "segoe-var", codeFont: "cascadia-code" };
    expect(parseAppearance(JSON.stringify(code))).toEqual({ ...kept, codeFont: "cascadia-code" });
  });

  it("restores every font on the list in all three settings", () => {
    for (const id of FONT_IDS) {
      const saved = { ...DEFAULT_APPEARANCE, uiFont: id, chatFont: id, codeFont: id };
      expect(parseAppearance(JSON.stringify(saved))).toEqual(saved);
    }
  });

  it("keeps a valid custom accent and drops one out of range", () => {
    const custom = {
      hue: 200,
      chroma: 0.1,
      light: { graphic: 0.6, text: 0.5 },
      dark: { graphic: 0.7, text: 0.8 },
    };
    expect(parseAppearance(JSON.stringify({ accent: custom })).accent).toEqual(custom);
    const bad = { ...custom, chroma: 2 };
    expect(parseAppearance(JSON.stringify({ accent: bad })).accent).toBe(DEFAULT_APPEARANCE.accent);
  });
});
