// Every font Settings › Appearance offers ships in the app (decisions/0017, decision 10). A font on the
// list without its file looks right on a computer that has it installed and wrong everywhere else,
// and one without its licence may not be shipped. Neither shows while developing.
import { globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { FONTS } from "../apps/web/src/theme/fonts.ts";
import { repoRoot } from "./lib/proc.mjs";

const src = join(repoRoot, "apps/web/src");

it("every font on the list ships with its files and its licence, and nothing else ships", () => {
  const css = readFileSync(join(src, "styles/fonts.css"), "utf8");
  const families = new Set();
  const files = new Set();
  for (const [, family, url] of css.matchAll(/font-family: "([^"]+)";[^}]*url\("([^"]+)"\)/g)) {
    families.add(family);
    files.add(resolve(src, "styles", url));
  }
  expect([...families].sort()).toEqual(
    Object.values(FONTS)
      .map((f) => f.label)
      .sort(),
  );
  const shipped = globSync("fonts/*/*.woff2", { cwd: src }).map((f) => resolve(src, f));
  expect(shipped.sort()).toEqual([...files].sort());
  for (const file of files) {
    const licence = readFileSync(join(dirname(file), "OFL.txt"), "utf8");
    expect(licence, file).toContain("SIL OPEN FONT LICENSE Version 1.1");
  }
});
