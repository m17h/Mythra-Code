// The Request changes message (product.md §2.6): what the agent is asked for, word for word, and
// that nothing is left out without saying so.
import type { Finding, FindingId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { changesMessage, type FailingCriterion, MAX_MESSAGE } from "./message.ts";

const finding = (over: Partial<Finding> = {}) =>
  ({
    id: "fnd_1",
    path: "src/tax.js",
    startLine: 5,
    endLine: 5,
    side: "new",
    severity: "blocker",
    body: "Round once, at the end.",
    source: "user",
    createdAt: "2026-12-21T10:00:00.000Z",
    quote: "  return lines.reduce(round, 0);",
    ...over,
  }) as Finding;
const failing = (text: string, exitCode?: number) =>
  ({ criterion: { id: `crt_${text}`, text }, exitCode }) as FailingCriterion;

const ASK = "Please make these changes, then say what you did about each one.";

describe("Request changes", () => {
  it.each<[string, Finding[], FailingCriterion[], string[]]>([
    ["has nothing to say without findings or failures", [], [], [""]],
    [
      "quotes the lines a finding is about",
      [finding()],
      [],
      [
        ASK,
        "",
        "1. Blocker: `src/tax.js`, line 5",
        "   >   return lines.reduce(round, 0);",
        "   Round once, at the end.",
      ],
    ],
    [
      "puts the worst first, then goes by file and line",
      [
        finding({ id: "fnd_4" as FindingId, severity: "note", path: "a.js", quote: "a" }),
        finding({ id: "fnd_3" as FindingId, startLine: 9, endLine: 12, quote: "b\n\nc\nd" }),
        finding({
          id: "fnd_2" as FindingId,
          severity: "shouldFix",
          body: "One.\n\nTwo.",
          quote: "",
        }),
        finding({ id: "fnd_1" as FindingId, quote: "e" }),
      ],
      [],
      [
        ASK,
        "",
        "1. Blocker: `src/tax.js`, line 5",
        "   > e",
        "   Round once, at the end.",
        "",
        "2. Blocker: `src/tax.js`, lines 9-12",
        "   > b",
        "   >",
        "   > c",
        "   > d",
        "   Round once, at the end.",
        "",
        "3. Should fix: `src/tax.js`, line 5",
        "   One.",
        "",
        "   Two.",
        "",
        "4. Note: `a.js`, line 5",
        "   > a",
        "   Round once, at the end.",
      ],
    ],
    [
      "says which lines are gone, and which were removed",
      [
        finding({ id: "fnd_1" as FindingId, outdated: true, quote: "x" }),
        finding({ id: "fnd_2" as FindingId, startLine: 6, endLine: 8, outdated: true, quote: "x" }),
        finding({ id: "fnd_3" as FindingId, startLine: 7, side: "old", endLine: 8, quote: "x" }),
        finding({
          id: "fnd_4" as FindingId,
          startLine: 8,
          side: "old",
          endLine: 8,
          quote: "x",
          outdated: true,
        }),
      ],
      [],
      [
        ASK,
        "",
        "1. Blocker: `src/tax.js`, line 5 of an earlier version (it has changed since)",
        "   > x",
        "   Round once, at the end.",
        "",
        "2. Blocker: `src/tax.js`, lines 6-8 of an earlier version (they have changed since)",
        "   > x",
        "   Round once, at the end.",
        "",
        "3. Blocker: `src/tax.js`, lines 7-8 from before your change, which you removed",
        "   > x",
        "   Round once, at the end.",
        "",
        "4. Blocker: `src/tax.js`, line 8 from before your change, which you removed (it's not removed any more)",
        "   > x",
        "   Round once, at the end.",
      ],
    ],
    [
      "lets one that's on no line speak for itself",
      [
        finding({
          severity: "shouldFix",
          path: "",
          startLine: 0,
          endLine: 0,
          quote: undefined,
          body: "src/cart.js, line 4: Still adds the tax itself.",
        }),
      ],
      [],
      [ASK, "", "1. Should fix", "   src/cart.js, line 4: Still adds the tax itself."],
    ],
    [
      "adds the checks that fail",
      [finding({ quote: "x" })],
      [failing("node --test", 1), failing("pnpm  lint")],
      [
        ASK,
        "",
        "1. Blocker: `src/tax.js`, line 5",
        "   > x",
        "   Round once, at the end.",
        "",
        "These checks have to pass too, and they fail on your files as they are now:",
        "- `node --test` (exit 1)",
        "- `pnpm lint`",
      ],
    ],
    [
      "can be about the checks alone",
      [],
      [failing("node --test", 1)],
      [
        "These checks have to pass before this is done, and they fail on your files as they are now. Please fix what makes them fail, then say what you changed.",
        "",
        "- `node --test` (exit 1)",
      ],
    ],
  ])("%s", (_, open, checks, lines) => {
    const m = changesMessage(open, checks);
    expect(m.text.split("\n")).toEqual(lines);
    expect(m).toMatchObject({ findings: open.length, criteria: checks.length });
  });

  it("names what it was written from, in the order it says it", () => {
    const open = [
      finding({ id: "fnd_2" as FindingId, severity: "note" }),
      finding({ id: "fnd_1" as FindingId }),
    ];
    expect(changesMessage(open, [failing("t")]).refs).toEqual([
      { kind: "finding", findingId: "fnd_1" },
      { kind: "finding", findingId: "fnd_2" },
      { kind: "criterion", criterionId: "crt_t" },
    ]);
  });

  it("cuts a long quote and says how much, and counts the findings that don't fit", () => {
    const quote = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
    const one = changesMessage([finding({ quote })], []).text;
    expect(one).toContain("   > line 12\n   > … 18 more lines\n   Round once");

    const many = Array.from({ length: 20 }, (_, i) =>
      finding({ id: `fnd_${i}` as FindingId, startLine: i + 1, body: "x".repeat(3_000) }),
    );
    const m = changesMessage(many, [failing("node --test", 1)]);
    expect(m.text.length).toBeLessThanOrEqual(MAX_MESSAGE + 200);
    expect(m.findings).toBeGreaterThan(5);
    expect(m.refs).toHaveLength(m.findings + 1);
    expect(m.text).toContain(`(${20 - m.findings} more didn't fit in this message.)`);
    expect(m.text).toContain("- `node --test` (exit 1)");
  });
});
