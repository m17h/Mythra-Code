// Finding the build to launch: the installer keeps several builds side by side, and the newest
// one may still be downloading.
// quirk: CURSOR-001
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findCursor, installRoot, versionLess } from "./install.ts";

const dir = mkdtempSync(join(tmpdir(), "mythra-cursor-install-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const platform = process.platform;
const env = { LOCALAPPDATA: join(dir, "Local") };
const node = platform === "win32" ? "node.exe" : "node";

function build(name: string, files: string[]): void {
  const at = join(installRoot(env, platform, dir), "versions", name);
  mkdirSync(at, { recursive: true });
  for (const f of files) writeFileSync(join(at, f), "");
}

describe("the Cursor install", () => {
  it("launches the newest complete build with its own Node", () => {
    expect(findCursor(env, platform, dir)).toBeNull();
    build("2026.08.11-e8db854", [node, "index.js"]);
    build("2026.09.02-10-15-00-1a2b3c4", [node, "index.js"]);
    build("2026.09.02-09-00-00-5d6e7f8", [node, "index.js"]);
    build("2026.10.01-9f8e7d6", ["index.js"]); // still downloading: no Node yet
    build("not-a-build", [node, "index.js"]);
    const found = findCursor(env, platform, dir);
    expect(found?.version).toBe("2026.09.02-10-15-00-1a2b3c4");
    expect(found?.node).toBe(
      join(installRoot(env, platform, dir), "versions", found?.version ?? "", node),
    );
  });

  it("orders versions by date and build time, against the minimum's bare date", () => {
    expect(versionLess("2026.08.10-abc1234", "2026.08.11")).toBe(true);
    expect(versionLess("2026.08.11-e8db854", "2026.08.11")).toBe(false);
    expect(versionLess("2026.9.2-01-00-00-abc", "2026.09.02-02-00-00-def")).toBe(true);
    expect(versionLess("garbage", "2026.08.11")).toBe(false);
  });
});
