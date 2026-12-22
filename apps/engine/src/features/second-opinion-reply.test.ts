import { FINDING_BODY_MAX } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { readReply } from "./second-opinion-reply.ts";

const DIR = process.platform === "win32" ? "C:\\Users\\m\\code-reviews\\ab12" : "/home/m/ab12";
const read = (...messages: string[]) => readReply(messages, DIR);

const finding = (o: object = {}) => ({
  path: "src/a.ts",
  startLine: 4,
  endLine: 6,
  side: "new",
  severity: "blocker",
  body: "It breaks.",
  ...o,
});
const reply = (o: object) => JSON.stringify(o, null, 2);

describe("reading a second opinion", () => {
  it("reads findings and the summary, in order", () => {
    const findings = [finding(), finding({ side: "old", severity: "note" })];
    expect(read(reply({ summary: "Mostly fine.", findings }))).toEqual({
      summary: "Mostly fine.",
      findings,
      raw: null,
    });
    expect(read(reply({ findings: [], summary: "Nothing to fix." }))).toEqual({
      summary: "Nothing to fix.",
      findings: [],
      raw: null,
    });
  });

  it("takes the last list, and keeps the prose around it", () => {
    const json = reply({ summary: "One bug.", findings: [finding()] });
    const got = read(
      'I\'ll answer as {"findings": []} once I have read it.',
      `I read both files.\n\n\`\`\`json\n${json}\n\`\`\`\nTell me if you want more.`,
    );
    expect(got.summary).toBe("I read both files.\n\nOne bug.\n\nTell me if you want more.");
    expect(got.findings).toEqual([finding()]);
    expect(got.raw).toBeNull();
  });

  it("is lenient about how a finding is spelled, never about what it means", () => {
    const got = read(
      reply({
        findings: [
          finding({
            path: `${DIR}\\src\\a.ts`,
            startLine: "4",
            endLine: 2,
            severity: "Should fix",
          }),
          finding({ path: "./src/a.ts", startLine: null, body: `See ${DIR}/src/b.ts.` }),
          finding({ path: null, line: 9 }),
          finding({ severity: "critical" }),
          finding({ body: " " }),
        ],
      }),
    );
    expect(got.findings).toEqual([
      finding({ endLine: 4, severity: "shouldFix" }),
      finding({ startLine: 0, endLine: 0, body: "See src/b.ts." }),
      finding({ path: "", startLine: 0, endLine: 0 }),
    ]);
    // A severity it made up and a finding that says nothing are kept as written.
    expect(got.raw).toContain('"severity": "critical"');
    expect(got.raw).toContain('"body": " "');
  });

  it("keeps the whole findings of a reply that stops halfway, and the rest as written", () => {
    const body = 'Use `if (a) { return "x"; }` here, or `[0]` there.';
    const whole = reply({ summary: "Cut.", findings: [finding({ body }), finding()] });
    const got = read(whole.slice(0, whole.lastIndexOf("It breaks") + 4));
    expect(got.summary).toBe("Cut.");
    expect(got.findings).toEqual([finding({ body })]);
    expect(got.raw).toMatch(/^\{[\s\S]*"body": "It b$/);

    const open = `\`\`\`json\n{"findings": [${reply(finding())}\n\`\`\``;
    expect(read(open)).toEqual({ summary: null, findings: [finding()], raw: null });
  });

  it("loses only the entry whose JSON is broken", () => {
    const broken = '{"path": "src/b.ts", "severity": note, "body": "No quotes."}';
    const got = read(`{"findings": [${broken}, ${reply(finding())}, "and a loose end"]}`);
    expect(got.findings).toEqual([finding()]);
    expect(got.raw).toBe(`${broken}\n\n"and a loose end"`);
  });

  it("hands back an answer that isn't findings at all, whole", () => {
    expect(read("Let me look.", "Looks good to me, except the null in a.ts.")).toEqual({
      summary: null,
      findings: [],
      raw: "Let me look.\n\nLooks good to me, except the null in a.ts.",
    });
    expect(read("", "  ")).toEqual({ summary: null, findings: [], raw: null });
  });

  it("bounds what a runaway reply can store", () => {
    const got = read(reply({ findings: Array.from({ length: 5_000 }, () => finding()) }));
    expect(got.findings).toHaveLength(100);
    expect(got.raw?.length).toBeLessThan(50_100);
    expect(got.raw).toMatch(/cut: \d+ more characters/);
  });

  it("cuts a finding that's too long to be one, and keeps all of it as written too", () => {
    const long = finding({ body: "x".repeat(FINDING_BODY_MAX) });
    const got = read(reply({ findings: [long, finding()] }));
    expect(got.findings.map((f) => f.body.length < FINDING_BODY_MAX)).toEqual([true, true]);
    expect(JSON.parse(got.raw ?? "")).toEqual(long);
  });
});
