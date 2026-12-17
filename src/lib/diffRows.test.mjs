import test from "node:test";
import assert from "node:assert/strict";
import { diffWords, gutterDigits, highlightDiff, intralineMarks, numberDiffLines } from "./diffRows.ts";

test("hunk headers set the old and new line numbers", () => {
  const rows = numberDiffLines([
    "diff --git a/a.ts b/a.ts",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -10,3 +10,4 @@ function x() {",
    " keep",
    "-old",
    "+new",
    "+more",
    "\\ No newline at end of file",
  ]);
  assert.deepEqual(rows.map((row) => row.kind), ["header", "header", "header", "hunk", "context", "del", "add", "add", "note"]);
  assert.deepEqual(rows[4], { kind: "context", oldLine: 10, newLine: 10 });
  assert.deepEqual(rows[5], { kind: "del", oldLine: 11 });
  assert.deepEqual(rows[6], { kind: "add", newLine: 11 });
  assert.deepEqual(rows[7], { kind: "add", newLine: 12 });
  assert.equal(gutterDigits(rows), 2);
});

test("a synthetic new-file hunk numbers the new side from 1", () => {
  const rows = numberDiffLines(["@@ new file · 2 lines @@", "+a", "+b"]);
  assert.deepEqual(rows.slice(1), [{ kind: "add", newLine: 1 }, { kind: "add", newLine: 2 }]);
});

test("a second file's header resets the hunk state", () => {
  const rows = numberDiffLines(["@@ -1 +1 @@", " a", "diff --git a/b.py b/b.py", "index 1..2", "@@ -5 +5 @@", "+x"]);
  assert.equal(rows[3].kind, "header");
  assert.deepEqual(rows[5], { kind: "add", newLine: 5 });
  assert.equal(gutterDigits(numberDiffLines(["@@ -1200 +1200 @@", " a"])), 4);
});

test("highlighting follows each file's language in a multi-file diff", () => {
  const lines = [
    "diff --git a/a.ts b/a.ts",
    "@@ -1 +1 @@",
    "+const a = 1;",
    "diff --git a/b.py b/b.py",
    "@@ -1 +1 @@",
    "+def b(): pass",
  ];
  const tokens = highlightDiff(lines);
  assert.equal(tokens[0], null);
  assert.ok(tokens[2].some((token) => token.kind === "keyword" && token.text === "const"));
  assert.ok(tokens[5].some((token) => token.kind === "keyword" && token.text === "def"));
});

test("a single file's diff uses the path it was given", () => {
  const tokens = highlightDiff(["@@ -1 +1 @@", "-x = 1", "+fn main() {}"], "src/main.rs");
  assert.ok(tokens[2].some((token) => token.kind === "keyword" && token.text === "fn"));
});

test("word marks cover only what changed inside a paired line", () => {
  const marks = diffWords("const total = price * count;", "const total = price * quantity;");
  assert.ok(marks);
  const before = "const total = price * count;";
  const after = "const total = price * quantity;";
  assert.deepEqual(marks.del.map((span) => before.slice(span.start, span.end)), ["count"]);
  assert.deepEqual(marks.add.map((span) => after.slice(span.start, span.end)), ["quantity"]);
});

test("adjacent changed words join across a single space", () => {
  const before = "return a b c;";
  const after = "return x y c;";
  const marks = diffWords(before, after);
  assert.ok(marks);
  assert.deepEqual(marks.del.map((span) => before.slice(span.start, span.end)), ["a b"]);
  assert.deepEqual(marks.add.map((span) => after.slice(span.start, span.end)), ["x y"]);
});

test("rewritten or overly long lines get no word marks", () => {
  assert.equal(diffWords("alpha beta gamma", "one two three four"), null);
  assert.equal(diffWords("x".repeat(401), "y".repeat(401)), null);
  assert.equal(diffWords("same", "same"), null);
});

test("removed and added runs pair line by line; lone runs stay unmarked", () => {
  const lines = ["@@ -1,3 +1,3 @@", " keep", "-let a = 1;", "-let b = 2;", "+let a = 10;", "+let b = 20;", "+let c = 3;", "-gone"];
  const rows = numberDiffLines(lines);
  const marks = intralineMarks(lines, rows);
  assert.equal(marks[0], null);
  assert.equal(marks[1], null);
  assert.deepEqual(marks[2]?.map((span) => lines[2].slice(1).slice(span.start, span.end)), ["1"]);
  assert.deepEqual(marks[4]?.map((span) => lines[4].slice(1).slice(span.start, span.end)), ["10"]);
  assert.deepEqual(marks[5]?.map((span) => lines[5].slice(1).slice(span.start, span.end)), ["20"]);
  assert.equal(marks[6], null);
  assert.equal(marks[7], null);
  assert.equal(intralineMarks(lines, rows, 3).length, 3);
});
