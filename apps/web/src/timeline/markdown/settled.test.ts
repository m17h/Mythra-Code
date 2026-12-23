import { describe, expect, it } from "vitest";
import { settled } from "./settled.ts";

describe("what's shown of a reply still being written", () => {
  it.each([
    ["half a word waits", "The session st", "The session "],
    ["a word with its space is shown", "The session ", "The session "],
    ["half a table row waits", "| a | b |\n| - | - |\n| 1 | tw", "| a | b |\n| - | - |\n"],
    ["half a fence waits", "Like so:\n\n```ty", "Like so:\n\n"],
    ["half a tag waits, in text without spaces too", `${"长".repeat(60)}</ma`, "长".repeat(60)],
    ["text without spaces isn't held back", `See ${"长".repeat(60)}`, `See ${"长".repeat(60)}`],
  ])("%s", (_, text, shown) => {
    expect(settled(text)).toBe(shown);
  });
});
