// Risk flags' rules where a wrong answer would mislead a reviewer: a package.json edit is a
// dependency change only when a dependency section changed; a deleted test is flagged as a test,
// not as a deleted file; documented placeholder keys and `.env.example` aren't secrets.
import { describe, expect, it } from "vitest";
import { type DiffFile, riskFlags, secretIn } from "./risks.ts";

const file = (path: string, status: DiffFile["status"], insertions = 1): DiffFile => ({
  path,
  status,
  insertions,
  deletions: 0,
  binary: false,
});

const stats = { files: 1, insertions: 1, deletions: 0, binary: 0 };

/** A whole-file patch of two texts with the same line count, as Git gives it. */
function fullPatch(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  const lines = [`@@ -1,${a.length} +1,${b.length} @@`];
  for (const [i, l] of a.entries()) {
    lines.push(...(l === b[i] ? [` ${l}`] : [`-${l}`, `+${b[i]}`]));
  }
  return lines.join("\n");
}

describe("risk flags", () => {
  it("call a package.json edit a dependency change only when a dependency moved", async () => {
    const base = '{\n"scripts": { "dev": "vite" },\n"dependencies": { "zod": "^4.0.0" }\n}';
    const scripts = base.replace('"vite"', '"vite --host"');
    const bumped = base.replace("^4.0.0", "^4.1.0");
    const flags = async (after: string) =>
      (
        await riskFlags({
          files: [file("package.json", "modified")],
          stats,
          defs: [],
          wholePatch: async () => fullPatch(base, after),
          patches: async () => new Map(),
        })
      ).map((r) => r.kind);

    expect(await flags(scripts)).toEqual([]);
    expect(await flags(bumped)).toEqual(["dependencyChanged"]);
  });

  it("flag a deleted test as a test, and leave .env.example alone", async () => {
    const flags = await riskFlags({
      files: [file("src/a.test.ts", "deleted", 0), file(".env.example", "modified")],
      stats,
      defs: [],
      wholePatch: async () => "",
      patches: async () => new Map([[".env.example", "+API_URL=http://localhost\n"]]),
    });

    expect(flags.map((r) => r.kind)).toEqual(["testsDeleted"]);
  });

  it("see credentials, but not documented placeholders", () => {
    expect(secretIn(`const k = "AKIA${"Z".repeat(16)}";`)).toBe("an AWS access key");
    expect(secretIn('aws_access_key_id = "AKIAIOSFODNN7EXAMPLE"')).toBeNull();
    expect(secretIn("-----BEGIN OPENSSH PRIVATE KEY-----")).toBe("a private key");
  });
});
