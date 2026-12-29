// What Cursor's own screen says, for the usage read (usage.ts): whether it waits for a prompt, whether
// `/usage` is the command Enter would run, and the plan's shares once they stand there. Words are matched
// whole, against what the CLI prints; anything else is no answer, never a guess.
// quirk: CURSOR-034
import type { LimitsReport, LimitWindowReport } from "@mythra/provider-kit";

type Lines = readonly string[];
const has = (lines: Lines, text: string) => lines.some((l) => l.includes(text));

/** The empty prompt. Nothing may be typed before it: on the sign-in screen any key starts a login. */
export const awaitsPrompt = (lines: Lines) =>
  lines.some((l) => /^\s*→ Plan, search, build anything$/.test(l));

/** Enter now runs the command. Without the menu's row, the text could go to a model as a prompt. */
export const offersUsage = (lines: Lines) =>
  lines.some((l) => /^\s*→ \/usage\s{2,}Show plan and on-demand usage$/.test(l));

/** A screen the read can't get past, in words for the log; null while there is none. */
export function blockedBy(lines: Lines): "signedOut" | "question" | null {
  if (has(lines, "Press any key to log in")) return "signedOut";
  if (has(lines, "Not logged in. Run /login first.")) return "signedOut";
  // Its start-up questions: trusting the folder, MCP servers, how commands run, another edition.
  const questions = [
    "Workspace Trust Required",
    "MCP Server Approval Required",
    "Command Execution",
    "Cursor Private Inference is available",
  ];
  return questions.some((q) => has(lines, q)) ? "question" : null;
}

export type UsageAnswer = { kind: "report"; report: LimitsReport } | { kind: "none" | "failed" };

/**
 * What `/usage` answered, null until all of it is there. `none`: this account's plan has no included
 * usage to show (a team that is billed by spending, or a plan the CLI knows nothing about).
 */
export function usageAnswer(lines: Lines, now: Date): UsageAnswer | null {
  if (has(lines, "Failed to load usage data:")) return { kind: "failed" };
  if (
    has(lines, "Usage details are not available for this plan in the CLI.") ||
    has(lines, "Enterprise spend details are not available for this account in the CLI.") ||
    has(lines, "Personal spend for the current billing period")
  ) {
    return { kind: "none" };
  }
  // Its header and its last line: between them stands a panel drawn to the end.
  const from = lines.findIndex((l) => l.trim() === "Monthly plan and on-demand usage");
  if (from < 1) return null;
  const panel = lines.slice(from + 1);
  if (!has(panel, "View in dashboard:")) return null;
  const share = (label: string): number | null => {
    const row = new RegExp(`^\\s*${label}\\s+(\\d{1,3})% used(?:\\s|$)`);
    const found = panel.flatMap((l) => row.exec(l)?.[1] ?? []);
    const value = Number(found[0]);
    return found.length === 1 && value <= 100 ? value : null;
  };
  const total = share("Included");
  if (total === null) return { kind: "failed" };
  const label = /\s(Resets \S.*)$/.exec(lines[from - 1] ?? "")?.[1];
  const resetsAt = label ? resetOf(label, now) : null;
  const windows: LimitWindowReport[] = [{ window: "monthly", usedPercent: total, resetsAt }];
  const parts = [
    ["monthly Auto", share("Auto")],
    ["monthly API", share("API")],
  ] as const;
  // Cursor prints 0% for a part its server left out. With some of the total used, two zeros say that.
  const known = total === 0 || parts.some(([, used]) => used !== null && used > 0);
  for (const [window, usedPercent] of parts) {
    if (known && usedPercent !== null) windows.push({ window, usedPercent, resetsAt });
  }
  return { kind: "report", report: { kind: "snapshot", windows } };
}

const DAY_MS = 86_400_000;
/** Longer than any month ahead: a date found no further on belongs to no billing month. */
const MAX_DAYS = 62;

/**
 * "Resets Jan 12" as a time: Cursor prints the month and the day (in UTC, in the computer's own
 * language) and leaves out the year and the hour. So it's the next such day, found by writing each one
 * the same way, and the end of it: an earlier time would call the month over while it still runs. Where
 * the local day ends first, that one, so the date shown stays Cursor's. Null for any other text.
 */
export function resetOf(label: string, now: Date): string | null {
  const plain = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();
  const written = [undefined, "en-US"].map(
    (locale) =>
      new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }),
  );
  const wanted = plain(label.replace(/^Resets /, ""));
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let n = 0; n <= MAX_DAYS; n++) {
    const day = new Date(today + n * DAY_MS);
    if (!written.some((f) => plain(f.format(day)) === wanted)) continue;
    const local = new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1);
    return new Date(Math.min(day.getTime() + DAY_MS, local.getTime()) - 1000).toISOString();
  }
  return null;
}
