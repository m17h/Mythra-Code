// Every place to type says whether spelling is checked there (decisions/0017, decision 16): on for
// prose, off for commands, paths and keys. The bug this guards: the browser's default differs between
// an input and a text box, so a field that says nothing underlines paths, or leaves prose unchecked.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { listRepoFiles } from "./lib/files.mjs";
import { repoRoot } from "./lib/proc.mjs";

/** Inputs nobody writes words in. `TextField` always says it, and checks only when asked to. */
const NOT_TEXT = /\btype="(?:checkbox|radio|file|range|date)"|\btype=\{q\.multiSelect/;

/** The tag's own text, from `<input` to its `/>`, with the `>` of its arrow functions skipped. */
const FIELD = /<(?:textarea|input)\b[\s\S]*?\/>/g;

it("every text field says whether its spelling is checked", () => {
  const files = listRepoFiles().filter((f) => /^apps\/web\/src\/.*(?<!\.test)\.tsx$/.test(f));
  const tags = files.flatMap((f) =>
    [...readFileSync(join(repoRoot, f), "utf8").matchAll(FIELD)].map(([tag]) => ({ f, tag })),
  );
  expect(tags.some(({ f }) => f === "apps/web/src/composer/Box.tsx")).toBe(true);
  const silent = tags.filter(({ tag }) => !/\bspellCheck\b/.test(tag) && !NOT_TEXT.test(tag));
  expect(silent.map(({ f, tag }) => `${f}: ${tag.slice(0, 60)}`)).toEqual([]);
});
