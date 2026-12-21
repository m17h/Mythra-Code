// @ file mentions as text: a path with a space must stay one mention (Claude Code reads `@"a b"`,
// but `@a b` as `@a`), an email address must never open the picker, and only the exact mentions
// picked in the box are drawn as chips, never a longer path they're the start of.
import { describe, expect, it } from "vitest";
import { insertMention, mentionFor, mentionRanges, typingAt } from "./tokens.ts";

describe("mention tokens", () => {
  it("quotes a path with whitespace so it stays one mention", () => {
    expect(mentionFor("src/app.ts")).toBe("@src/app.ts");
    expect(mentionFor("design notes/Sandbox ideas.md")).toBe('@"design notes/Sandbox ideas.md"');
  });

  it("opens on an @ that starts a word, never inside one", () => {
    expect(typingAt("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(typingAt("see @src/ap and", 11)).toEqual({ start: 4, end: 11, query: "src/ap" });
    // The caret inside a word: the query is what's before it, the whole word is replaced.
    expect(typingAt("see @src/app.ts", 8)).toEqual({ start: 4, end: 15, query: "src" });
    expect(typingAt("mail me@example.com", 19)).toBeNull();
    expect(typingAt("see @src/app.ts now", 19)).toBeNull();
    expect(typingAt('see @"design notes', 18)).toBeNull();
  });

  it("replaces the whole word being typed and leaves one space after it", () => {
    const text = "compare @bo with this";
    const typing = typingAt(text, 10);
    if (!typing) throw new Error("no mention at the caret");
    expect(insertMention(text, typing, "apps/Box.tsx")).toEqual({
      text: "compare @apps/Box.tsx with this",
      caret: 22,
    });
    const end = typingAt("look at @bo", 11);
    if (!end) throw new Error("no mention at the caret");
    expect(insertMention("look at @bo", end, "a b.md")).toEqual({
      text: 'look at @"a b.md" ',
      caret: 18,
    });
  });

  it("draws only the picked mentions, followed by an end, a space or punctuation", () => {
    const picked = ["@src/app.ts", '@"design notes/a.md"'];
    const text = 'Fix @src/app.ts, not @src/app.tsx or x@src/app.ts; see @"design notes/a.md".';
    expect(mentionRanges(text, picked).map(([a, b]) => text.slice(a, b))).toEqual([
      "@src/app.ts",
      '@"design notes/a.md"',
    ]);
    expect(mentionRanges("@a.ts.bak @a.ts", ["@a.ts", "@a.ts.bak"])).toEqual([
      [0, 9],
      [10, 15],
    ]);
  });
});
