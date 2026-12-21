import { describe, expect, it } from "vitest";
import { anchorOf, locate, parsePlan } from "./index.ts";

const PLAN = `# Plan
## Alpha
- [ ] A1 [P] Parser for plans
- [ ] A2 Board
- [ ] Write tests
- [ ] Ship it to everyone
- [ ] Ship it to nobody
## Beta
- [ ] Write tests
- [ ] B1 Dispatch
`;

/** Where the item that said `said` in PLAN (its first line with that) is found after an edit. */
function after(said: string, edit: (plan: string) => string) {
  const before = parsePlan(PLAN);
  const line = PLAN.split("\n").findIndex((l) => l.includes(said)) + 1;
  const item = before.items.find((i) => i.line === line);
  if (!item) throw new Error(`no item says ${said}`);
  const r = locate(parsePlan(edit(PLAN)), anchorOf(before, item));
  if (r.state === "missing") return "missing";
  if (r.state === "ambiguous") return r.items.map((i) => `${i.id ?? ""} ${i.text}`.trim());
  return `${r.item.id ?? ""} ${r.item.text}${r.changed ? " (changed)" : ""}${r.moved ? " (moved)" : ""}`.trim();
}

const A1 = "- [ ] A1 [P] Parser for plans\n";
const ALPHA_TESTS = "- [ ] Write tests\n- [ ] Ship it to everyone\n";

describe("locate", () => {
  it.each<[string, string, (p: string) => string, string | string[]]>([
    [
      "reordered, ticked and re-wrapped, with new items around it",
      "A1",
      (p) =>
        p
          .replace(A1, "")
          .replace(
            "- [ ] A2 Board\n",
            "- [x] A2 Board\n- [ ] A0 New\n- [x] A1 [P] Parser\n  for plans\n",
          ),
      "A1 Parser for plans",
    ],
    [
      "reworded",
      "A1",
      (p) => p.replace("for plans", "for everything"),
      "A1 Parser for everything (changed)",
    ],
    [
      "given a sub-item",
      "A1",
      (p) => p.replace(A1, `${A1}  - [ ] and tags\n`),
      "A1 Parser for plans (changed)",
    ],
    [
      "put under another heading",
      "A1",
      (p) => p.replace(A1, "").replace("## Beta\n", `## Beta\n${A1}`),
      "A1 Parser for plans (moved)",
    ],
    ["given another ID", "A1", (p) => p.replace("A1", "A9"), "A9 Parser for plans (changed)"],
    [
      "renumbered, its ID now another item's: never picks one by itself",
      "A1",
      (p) =>
        p
          .replace("A2 Board", "A3 Board")
          .replace(A1, "- [ ] A1 Read files\n- [ ] A2 [P] Parser for plans\n"),
      ["A2 Parser for plans", "A1 Read files"],
    ],
    [
      "written twice",
      "A1",
      (p) => p.replace(A1, A1 + A1),
      ["A1 Parser for plans", "A1 Parser for plans"],
    ],
    ["deleted", "A1", (p) => p.replace(A1, ""), "missing"],
    [
      "without an ID, where the same words are also under another heading",
      "Write tests",
      (p) => p.replace(ALPHA_TESTS, "- [ ] Ship it to everyone\n- [ ] Write tests\n"),
      "Write tests",
    ],
    [
      "without an ID, deleted: the same words elsewhere are another item",
      "Write tests",
      (p) => p.replace(ALPHA_TESTS, "- [ ] Ship it to everyone\n"),
      "missing",
    ],
    [
      "without an ID, edited where it was",
      "Ship it to everyone",
      (p) => p.replace("to everyone", "to everyone on Friday"),
      "Ship it to everyone on Friday (changed)",
    ],
    [
      "without an ID, deleted: the next item, much like it, isn't it",
      "Ship it to everyone",
      (p) => p.replace("- [ ] Ship it to everyone\n", ""),
      "missing",
    ],
  ])("%s", (_name, said, edit, expected) => {
    expect(after(said, edit)).toEqual(expected);
  });

  it("names items by ID, and repeats apart, within one version", () => {
    const keys = parsePlan(
      "- [ ] A1 x\n- [ ] A2 x\n- [ ] A2 y\n- [ ] same\n- [ ] same\n",
    ).items.map((i) => i.key);
    expect(keys[0]).toBe("A1");
    expect(new Set(keys).size).toBe(5);
    expect(keys.slice(1).every((k) => k.startsWith("~"))).toBe(true);
  });
});
