import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { criteriaOf, openWithin, parsePlan, tickItems, tickPatch } from "./index.ts";

const said = (source: string) =>
  parsePlan(source).items.map((i) => [i.key, i.parallel ? "P" : "", i.tags.join("|"), i.text]);

describe("parsePlan", () => {
  // Other agents tick and reword this plan all the time: only what stays true of it is checked.
  it("reads every item of this repo's own plan", () => {
    const source = readFileSync(
      new URL("../../../docs/rebuild/PLAN.md", import.meta.url),
      "utf8",
    ).replaceAll("\r\n", "\n");
    const lines = source.split("\n");
    const plan = parsePlan(source);
    // The legend's `- [ ]` in a sentence and the dropped M7.1 bullet aren't items.
    const boxes = lines.flatMap((l, i) => (/^\s*- \[[ x]\] /.test(l) ? [i + 1] : []));
    expect(plan.items.map((i) => i.line)).toEqual(boxes);
    expect(plan.items.some((i) => i.id === "M7.1")).toBe(false);
    for (const item of plan.items) {
      expect(source.slice(item.mark - 1, item.mark + 2)).toBe(item.checked ? "[x]" : "[ ]");
      const parent = item.parent === null ? null : plan.items[item.parent];
      if (parent) expect(item.line > parent.line && item.line <= parent.endLine).toBe(true);
      // An ID here names its milestone: `M5.1` is under `M5 · Plans`, and no other item has it.
      if (item.id === null) continue;
      expect(item.key).toBe(item.id);
      // A finding (`F1`, `G1`; decisions/0017, 0019) is filed under the item it came from, not its milestone,
      // and an update's item (`U1`) has no milestone.
      if (parent || !item.id.includes(".")) continue;
      const heading = plan.sections[item.section ?? -1]?.title;
      expect(heading?.split(" ")[0]).toBe(item.id.split(".")[0]);
    }
    expect(plan.sections.find((s) => s.title.startsWith("M5 "))?.intro).toMatch(/^Deliverable: /);
    expect(plan.items.find((i) => i.id === "M5.2")?.parallel).toBe(true);
  });

  it("takes an ID, [P] and tags only from the start of an item", () => {
    expect(
      said(
        [
          "- [ ] M5.2 [P] (PC) Board; links (PC) and [P] later",
          "- [x] [P] (Mac, after the light; decisions/0014) **M3.8** Mac pass",
          "- [ ] **M1.1 Store.** Worker",
          "- [ ] [P](https://example.com) is a link, not a mark",
          "- [ ] Fix the (PC) build",
          "- [ ] M2.1",
        ].join("\n"),
      ),
    ).toEqual([
      ["M5.2", "P", "PC", "Board; links (PC) and [P] later"],
      ["M3.8", "P", "Mac|after the light|decisions/0014", "Mac pass"],
      ["M1.1", "", "", "**Store.** Worker"],
      [expect.stringMatching(/^~/), "", "", "[P](https://example.com) is a link, not a mark"],
      [expect.stringMatching(/^~/), "", "", "Fix the (PC) build"],
      ["M2.1", "", "", ""],
    ]);
  });

  it("skips what only looks like an item, and keeps wrapped text and nesting", () => {
    const plan = parsePlan(
      [
        "---",
        "todo: [ ]",
        "- [ ] front matter",
        "---",
        "# Plan",
        "```md",
        "- [ ] fenced",
        "```",
        "<!--",
        "- [ ] commented out",
        "-->",
        "> - [ ] quoted",
        "",
        "    - [ ] indented code",
        "",
        "## One",
        "The point of it,",
        "in two lines.",
        "",
        "* [ ] A1 First, wrapped",
        "without indentation",
        "  1. [X] a sub-item",
        "  2. plain note",
        "     ~~~",
        "- [ ] fenced in a note",
        "     ~~~",
        "",
        "  A last paragraph.",
        "- [ ]no space, no box",
        "+ [ ] A2 Next",
      ].join("\n"),
    );
    expect(plan.items.map((i) => [i.text, i.checked, i.parent, i.line, i.endLine])).toEqual([
      ["First, wrapped without indentation", false, null, 20, 28],
      ["a sub-item", true, 0, 22, 22],
      ["Next", false, null, 30, 30],
    ]);
    expect(plan.items[0]?.body.split("\n")[0]).toBe("1. [X] a sub-item");
    expect(plan.items[0]?.body.split("\n").at(-1)).toBe("A last paragraph.");
    expect(plan.sections.at(-1)).toMatchObject({
      title: "One",
      path: ["One"],
      intro: "The point of it, in two lines.",
    });
  });
});

describe("tickItems", () => {
  it("changes one character a box, whatever the file's line endings and byte order mark", () => {
    const source =
      "\ufeff# Plan\r\n- [x] A1 Done\r\n- [ ] A2 Next\r\n  - [ ] one\r\n  notes\r\n  more\r\n  - [X] two\r\n    - [ ] three\r\n- [ ] A3 Last";
    const plan = parsePlan(source);
    const item = plan.items[1];
    if (!item) throw new Error("no item");
    const ticks = [item, ...openWithin(plan, item)];
    const ticked = source.replace("[ ] A2", "[x] A2").replace("[ ] one", "[x] one");
    expect(tickItems(source, ticks)).toBe(ticked.replace("[ ] three", "[x] three"));
    expect(tickPatch("docs/PLAN.md", source, ticks).split("\n").slice(2)).toEqual([
      "@@ -2,4 +2,4 @@",
      " - [x] A1 Done",
      "-- [ ] A2 Next",
      "+- [x] A2 Next",
      "-  - [ ] one",
      "+  - [x] one",
      "   notes",
      "@@ -7,3 +7,3 @@",
      "   - [X] two",
      "-    - [ ] three",
      "+    - [x] three",
      " - [ ] A3 Last",
      "",
    ]);
    // An item that is already ticked, or one from another version of the file, is never written.
    expect(() => tickItems(tickItems(source, ticks), ticks)).toThrow("Line 3 isn't open");
  });
});

describe("criteriaOf", () => {
  it("asks for the open sub-items, else for each thing the sentence lists", () => {
    const plan = parsePlan(
      [
        "- [ ] Board view (a; b); links, e.g. The task; `x; y` works. Ship it.",
        "- [ ] Both computers",
        "  - [x] (PC) done",
        "  - [ ] (Mac) the same there",
      ].join("\n"),
    );
    const [first, second] = plan.items.map((i) => criteriaOf(plan, i));
    expect(first).toEqual(["Board view (a; b)", "Links, e.g. The task", "`x; y` works", "Ship it"]);
    expect(second).toEqual(["Mac: the same there"]);
  });
});
