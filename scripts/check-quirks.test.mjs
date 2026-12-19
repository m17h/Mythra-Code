import { describe, expect, it } from "vitest";
import { evaluate, findCitations, parseQuirkDocs } from "./check-quirks.mjs";

const doc = (text) => [{ file: "docs/providers/codex.md", text }];

describe("parseQuirkDocs", () => {
  it("reads heading definitions and their Status line, even past sub-headings", () => {
    const { quirks, errors, warnings } = parseQuirkDocs(
      doc(
        [
          "# Codex quirks",
          "### CODEX-001 — result before start reply",
          "#### Fixture",
          "- **Status:** active (Isolated mode only)",
          "### `CODEX-002` Windows shim",
          "- Status: obsolete-with-sdk",
          "### CODEX-003: newer CLI",
          "- Status: unverified",
          "### CODEX-004 unused feature",
          "- Status: deferred (not used yet)",
          "## Notes",
          "- Status: active",
        ].join("\r\n"),
      ),
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(quirks.get("CODEX-001")).toMatchObject({ status: "active", line: 2, enforced: false });
    expect(quirks.get("CODEX-002")?.status).toBe("obsolete");
    expect(quirks.get("CODEX-003")?.status).toBe("unverified");
    expect(quirks.get("CODEX-004")?.status).toBe("deferred");
  });

  it("reads table rows, using the Status column when there is one", () => {
    const { quirks, warnings } = parseQuirkDocs(
      doc(
        [
          "Citations: enforced",
          "",
          "| ID | Symptom | Status |",
          "| --- | --- | --- |",
          "| CODEX-010 | drops deltas | **active** |",
          "",
          "| ID | Symptom |",
          "| --- | --- |",
          "| PLAT-WIN-001 | rustup hard links |",
        ].join("\n"),
      ),
    );
    expect(quirks.get("CODEX-010")).toMatchObject({ status: "active", enforced: true });
    expect(quirks.get("PLAT-WIN-001")?.status).toBe("unverified");
    expect(warnings).toEqual([expect.stringContaining("PLAT-WIN-001")]);
  });

  it("flags duplicate IDs across files and warns on unknown statuses", () => {
    const { errors, warnings, quirks } = parseQuirkDocs([
      { file: "docs/providers/a.md", text: "## GIT-001 one\n- Status: flaky" },
      { file: "docs/providers/b.md", text: "## GIT-001 again\n- Status: active" },
    ]);
    expect(errors).toEqual([expect.stringContaining("defined twice")]);
    expect(warnings).toEqual([expect.stringContaining('status "flaky"')]);
    expect(quirks.get("GIT-001")?.status).toBe("unverified");
  });

  it("reads deferred, which an enforced registry doesn't require citing", () => {
    const { quirks, warnings } = parseQuirkDocs(
      doc("Citations: enforced\n\n### CLAUDE-009 sign-in\n- Status: deferred (M7.2)"),
    );
    expect(warnings).toEqual([]);
    expect(quirks.get("CLAUDE-009")?.status).toBe("deferred");
    expect(evaluate(quirks, [])).toEqual([]);
  });
});

describe("citations", () => {
  it("finds single and comma-separated citations in comments", () => {
    const text =
      'const a = 1; // quirk: CODEX-001\n  /* quirk: GIT-002, PLAT-WIN-001 */\nconst s = "quirk: NOPE-1";';
    expect(findCitations("x.ts", text).map((c) => `${c.id}@${c.line}`)).toEqual([
      "CODEX-001@1",
      "GIT-002@2",
      "PLAT-WIN-001@2",
    ]);
  });

  it("fails on unknown and obsolete citations, and on uncited active (not deferred) quirks once enforced", () => {
    const q = (status, enforced) => ({ file: "f.md", line: 1, status, enforced });
    const quirks = new Map([
      ["A-001", q("active", true)],
      ["A-002", q("obsolete", true)],
      ["A-003", q("unverified", true)],
      ["A-004", q("deferred", true)],
      ["B-001", q("active", false)],
    ]);
    const errors = evaluate(quirks, [
      { id: "A-002", file: "x.ts", line: 1 },
      { id: "A-999", file: "x.ts", line: 2 },
    ]);
    expect(errors).toEqual([
      expect.stringMatching(/obsolete quirk A-002/),
      expect.stringMatching(/A-999, which no docs/),
      expect.stringMatching(/A-001 .* is active but no code cites it/),
    ]);
  });
});
