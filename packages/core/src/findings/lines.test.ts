// Where a finding's lines go (lifecycle.md §9.5), against Git's own patches: a note that ends up on
// the wrong lines is worse than one that says its lines are gone.
import { describe, expect, it } from "vitest";
import { parsePatch } from "../engine/diffs.ts";
import { type Anchor, followNew, followOld, linesOn, quoteOf } from "./lines.ts";

const on = (side: Anchor["side"], startLine: number, ...lines: string[]): Anchor => ({
  side,
  startLine,
  endLine: startLine + lines.length - 1,
  lines,
});
const hunks = (...patch: string[]) => parsePatch(patch.join("\n")).hunks;

const total = on("new", 4, "function total(lines) {", "  return lines.reduce(add, 0);", "}");

describe("lines of the attempt's files", () => {
  it.each<[string, Anchor, string[], [number, number, string] | null]>([
    [
      "stay when the file didn't change",
      total,
      [],
      [4, 6, "function total(lines) {\n  return lines.reduce(add, 0);\n}"],
    ],
    [
      "go down with lines added above",
      total,
      ["@@ -0,0 +1,2 @@", "+// Money", "+// in cents"],
      [6, 8, "function total(lines) {\n  return lines.reduce(add, 0);\n}"],
    ],
    [
      "go up with lines removed above, whatever happens below",
      total,
      [
        "@@ -1,2 +0,0 @@",
        "-// Money",
        "-// in cents",
        "@@ -9 +7,2 @@",
        "-old();",
        "+a();",
        "+b();",
      ],
      [2, 4, "function total(lines) {\n  return lines.reduce(add, 0);\n}"],
    ],
    [
      "take in what was put between them",
      total,
      ["@@ -4,0 +5 @@", "+  check(lines);"],
      [4, 7, "function total(lines) {\n  check(lines);\n  return lines.reduce(add, 0);\n}"],
    ],
    [
      "keep the ones that are left, with the new line between them",
      total,
      ["@@ -5 +5 @@", "-  return lines.reduce(add, 0);", "+  return sum(lines);"],
      [4, 6, "function total(lines) {\n  return sum(lines);\n}"],
    ],
    [
      "end at the nearest bracket, not at the one Git pairs with theirs",
      total,
      [
        "@@ -5 +5,5 @@",
        "-  return lines.reduce(add, 0);",
        "+  return sum(lines);",
        "+}",
        "+",
        "+function sum(lines) {",
        "+  return lines.length;",
      ],
      [4, 6, "function total(lines) {\n  return sum(lines);\n}"],
    ],
    [
      "start at the nearest one too",
      on("new", 4, "/**", " * Adds them up.", " */"),
      ["@@ -4,0 +5,4 @@", "+ * The rate.", "+ */", "+", "+/**"],
      [8, 10, "/**\n * Adds them up.\n */"],
    ],
    [
      "lose a changed end",
      on("new", 5, "  const tax = lines.reduce(add, 0);", "  return tax;"),
      ["@@ -6 +6 @@", "-  return tax;", "+  return Math.round(tax);"],
      [5, 5, "  const tax = lines.reduce(add, 0);"],
    ],
    [
      "are gone once all of them changed",
      on("new", 5, "  return lines.reduce(add, 0);"),
      ["@@ -5 +5 @@", "-  return lines.reduce(add, 0);", "+  return sum(lines);"],
      null,
    ],
    [
      "are gone when only a bracket is left of them",
      total,
      [
        "@@ -4,2 +4,2 @@",
        "-function total(lines) {",
        "-  return lines.reduce(add, 0);",
        "+const total = (lines) => {",
        "+  return sum(lines);",
      ],
      null,
    ],
    [
      "are followed when they're only a bracket",
      on("new", 6, "}"),
      ["@@ -0,0 +1 @@", "+// Money"],
      [7, 7, "}"],
    ],
    [
      "are found where they were cut and pasted to",
      total,
      [
        "@@ -4,3 +3,0 @@",
        "-function total(lines) {",
        "-  return lines.reduce(add, 0);",
        "-}",
        "@@ -20,0 +18,4 @@",
        "+",
        "+function total(lines) {",
        "+  return lines.reduce(add, 0);",
        "+}",
      ],
      [19, 21, "function total(lines) {\n  return lines.reduce(add, 0);\n}"],
    ],
    [
      "are found again indented",
      on("new", 5, "  return lines.reduce(add, 0);"),
      [
        "@@ -5 +5,3 @@",
        "-  return lines.reduce(add, 0);",
        "+  if (lines.length > 0) {",
        "+    return lines.reduce(add, 0);",
        "+  }",
      ],
      [6, 6, "    return lines.reduce(add, 0);"],
    ],
    [
      "aren't guessed when the same text was added twice",
      on("new", 5, "  return lines.reduce(add, 0);"),
      [
        "@@ -5 +4,0 @@",
        "-  return lines.reduce(add, 0);",
        "@@ -20,0 +20,2 @@",
        "+  return lines.reduce(add, 0);",
        "+  return lines.reduce(add, 0);",
      ],
      null,
    ],
    [
      "aren't guessed from a line that could be anyone's",
      on("new", 5, "  return null;"),
      ["@@ -5 +4,0 @@", "-  return null;", "@@ -30,0 +30 @@", "+  return null;"],
      null,
    ],
    [
      "are gone with their file",
      on("new", 1, "export const rate = 0.2;"),
      [
        "diff --git a/src/rate.js b/src/rate.js",
        "deleted file mode 100644",
        "--- a/src/rate.js",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-export const rate = 0.2;",
      ],
      null,
    ],
  ])("%s", (_, from, patch, to) => {
    const place = followNew(from, hunks(...patch));
    expect(place && [place.startLine, place.endLine, place.quote]).toEqual(to);
  });
});

describe("lines the attempt removed", () => {
  const removed = on("old", 7, "  if (!user) return null;", "  audit(user);");
  it.each<[string, string[], [number, number, string] | null]>([
    [
      "keep their numbers from before the change",
      [
        "@@ -1,0 +2,3 @@",
        "+a",
        "+b",
        "+c",
        "@@ -7,2 +9,0 @@",
        "-  if (!user) return null;",
        "-  audit(user);",
      ],
      [7, 8, "  if (!user) return null;\n  audit(user);"],
    ],
    [
      "are the ones still removed when some were put back",
      [
        "@@ -6,3 +6,2 @@",
        "   const user = load();",
        "   if (!user) return null;",
        "-  audit(user);",
      ],
      [8, 8, "  audit(user);"],
    ],
    [
      "are gone once they were put back",
      ["@@ -9 +9 @@", "-  return user;", "+  return clean(user);"],
      null,
    ],
  ])("%s", (_, patch, to) => {
    const place = followOld(removed, hunks(...patch));
    expect(place && [place.startLine, place.endLine, place.quote]).toEqual(to);
  });
});

describe("a patch's lines", () => {
  it("are read per file: the headers of a second one aren't lines of the first", () => {
    // Git doesn't pair a renamed file that changed too much: its deletion, then its addition.
    const both = hunks(
      "diff --git a/old.js b/old.js",
      "--- a/old.js",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-const a = 1;",
      "diff --git a/new.js b/new.js",
      "--- /dev/null",
      "+++ b/new.js",
      "@@ -0,0 +1 @@",
      "+const b = 2;",
    );
    expect([...linesOn("old", both)]).toEqual([[1, { text: "const a = 1;", changed: true }]]);
    expect([...linesOn("new", both)]).toEqual([[1, { text: "const b = 2;", changed: true }]]);
  });

  it("are quoted whole up to a bound, and never with a carriage return", () => {
    const many = Array.from({ length: 60 }, (_, i) => `line ${i + 1}\r`);
    expect(quoteOf(many).split("\n")).toEqual(
      Array.from({ length: 40 }, (_, i) => `line ${i + 1}`),
    );
    expect(quoteOf(["x".repeat(9_000)])).toHaveLength(4_000);
  });
});
