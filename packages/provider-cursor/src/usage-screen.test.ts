// What Cursor's `/usage` screen is taken to say. A wrong reading shows a wrong share of a paid plan, so
// anything but the whole, exact panel is no value. The texts are the CLI's own (CURSOR-034).
import { describe, expect, it } from "vitest";
import { offersUsage, resetOf, usageAnswer } from "./usage-screen.ts";

const NOW = new Date("2026-12-29T12:00:00Z");
/** The last second of a day Cursor names: the UTC day's, or the local one's where that ends first. */
const endOf = (y: number, m: number, d: number) => {
  const end = Math.min(Date.UTC(y, m - 1, d + 1), new Date(y, m - 1, d + 1).getTime());
  return new Date(end - 1000).toISOString();
};

const panel = (o: { total?: string; auto?: string; api?: string; label?: string } = {}) => [
  "  Cursor Agent",
  "─".repeat(60),
  ` Usage • Pro                                ${o.label ?? "Resets Jan 12"}`,
  " Monthly plan and on-demand usage",
  "",
  " Category        Current             Usage",
  ` Included        ${o.total ?? "42%"} used            ██████░░░░░░░░`,
  `   Auto          ${o.auto ?? "57%"} used            ████████░░░░░░`,
  `   API           ${o.api ?? "8%"} used             █░░░░░░░░░░░░░`,
  " On-Demand       $3.50 / $20         ██░░░░░░░░░░░░",
  "",
  " $16.50 remaining",
  "",
  " View in dashboard: cursor.com/dashboard?tab=usage",
];
/** Each window as "name used% reset". */
const read = (lines: string[]) => {
  const a = usageAnswer(lines, NOW);
  return a?.kind === "report"
    ? a.report.windows.map((w) => `${w.window} ${w.usedPercent}% ${w.resetsAt}`)
    : (a?.kind ?? null);
};

describe("the usage panel", () => {
  const jan = endOf(2027, 1, 12);

  it.each<[string, string[], ReturnType<typeof read>]>([
    [
      "the month and its parts",
      panel(),
      [`monthly 42% ${jan}`, `monthly Auto 57% ${jan}`, `monthly API 8% ${jan}`],
    ],
    [
      "a used-up month",
      panel({ total: "100%", auto: "100%", api: "100%" }),
      [`monthly 100% ${jan}`, `monthly Auto 100% ${jan}`, `monthly API 100% ${jan}`],
    ],
    [
      "a month without a date",
      panel({ label: "Current period" }),
      ["monthly 42% null", "monthly Auto 57% null", "monthly API 8% null"],
    ],
    // Cursor prints 0% for a part its server left out.
    ["parts nobody reported", panel({ auto: "0%", api: "0%" }), [`monthly 42% ${jan}`]],
    [
      "an unused month",
      panel({ total: "0%", auto: "0%", api: "0%" }),
      [`monthly 0% ${jan}`, `monthly Auto 0% ${jan}`, `monthly API 0% ${jan}`],
    ],
    ["a panel still being drawn", panel().slice(0, 8), null],
    ["a share it doesn't know", panel({ total: "lots" }), "failed"],
    [
      "a plan the CLI knows nothing about",
      ["  Usage details are not available for this plan in the CLI."],
      "none",
    ],
    [
      "a team that pays by spending",
      [
        " Usage • Enterprise     Resets Jan 12",
        " Personal spend for the current billing period",
        " Current cycle     $12",
      ],
      "none",
    ],
    [
      "Cursor's servers out of reach",
      ["  Failed to load usage data: ", "  [unavailable] fetch failed"],
      "failed",
    ],
    ["the load still going", ["  Loading usage data..."], null],
  ])("reads %s", (_, lines, expected) => {
    expect(read(lines)).toEqual(expected);
  });
});

it("knows Enter would run the command, and not send it as a prompt", () => {
  const typed = "  → /usage";
  const row = "   → /usage                    Show plan and on-demand usage";
  expect(offersUsage([typed, "", row])).toBe(true);
  expect(offersUsage([typed])).toBe(false);
  expect(offersUsage([typed, "   → /usage-report             Something else"])).toBe(false);
});

describe("the reset date", () => {
  it("is the end of the next such day, never one that has passed", () => {
    expect(resetOf("Resets Jan 12", NOW)).toBe(endOf(2027, 1, 12));
    expect(resetOf("Resets Dec 29", NOW)).toBe(endOf(2026, 12, 29));
    expect(resetOf("Resets Dec 28", NOW)).toBeNull();
    expect(resetOf("Resets soon", NOW)).toBeNull();
  });
});
