// The OS's settings never change the app (decisions/0017, decision 6). The bug this guards: Windows'
// "Animation effects" was off, so the composer jumped instead of gliding, and nothing in Mythra said
// why. One media query, or one date formatted without a locale, brings that back unseen, because it
// looks right on the computer it was written on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { listRepoFiles } from "./lib/files.mjs";
import { repoRoot } from "./lib/proc.mjs";

/** Dates, numbers and sorting have one home, with the app's fixed locale. */
const LOCALE_HOME = "apps/web/src/locale.ts";
const LOCALE = /\.toLocale\w*String\(|\bIntl\.|\.localeCompare\(|navigator\.languages?\b/;
const PREFERENCE =
  /\((?:prefers-|forced-colors|inverted-colors)|color-scheme:\s*(?:normal|light dark|dark light)|\bsystem-ui\b|\b(?:AccentColor|CanvasText|ButtonFace|ButtonText|HighlightText|GrayText)\b/;

it("nothing in the UI reads an OS preference or the computer's locale", () => {
  const files = listRepoFiles().filter(
    (f) => /^apps\/web\/(?:src|public|index\.html)/.test(f) && /\.(?:tsx?|css|html|js)$/.test(f),
  );
  expect(files).toContain(LOCALE_HOME);
  const found = files.flatMap((f) =>
    readFileSync(join(repoRoot, f), "utf8")
      .split("\n")
      .flatMap((line, i) =>
        PREFERENCE.test(line) || (f !== LOCALE_HOME && LOCALE.test(line))
          ? [`${f}:${i + 1}: ${line.trim()}`]
          : [],
      ),
  );
  expect(found).toEqual([]);
});
