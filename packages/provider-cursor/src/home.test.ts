// The saved-sign-in check and the settings copy: a wrong answer either deletes the user's Cursor
// sign-in or keeps Cursor from ever starting, and a stale copy would carry old "allow always"
// entries into new sessions. Cases from docs/providers/cursor.md.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cursorHome, hasStoredApiKey, refreshConfigCopy } from "./home.ts";

const dir = mkdtempSync(join(tmpdir(), "mythra-cursor-home-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the saved sign-in", () => {
  // quirk: CURSOR-004
  it.each([
    ["an API key", { apiKey: "crsr_x" }, true],
    ["account tokens only", { accessToken: "a.b.c", refreshToken: "d.e.f" }, false],
    ["an empty API key", { apiKey: "" }, false],
    ["no file", null, false],
    ["unreadable JSON", "{not json", false],
  ] as const)("with %s → %s", (_, content, expected) => {
    const file = join(dir, `auth-${String(expected)}-${Math.random()}.json`);
    if (content !== null)
      writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    expect(hasStoredApiKey(file)).toBe(expected);
  });
});

describe("the settings copy", () => {
  // quirk: CURSOR-002, CURSOR-008
  it("is replaced on every start, and removed when the user's settings go away", () => {
    const user = join(dir, "user-cursor");
    const home = cursorHome(join(dir, "mythra-cursor"), process.platform);
    const copy = join(home.config, "cli-config.json");
    mkdirSync(user, { recursive: true });
    writeFileSync(join(user, "cli-config.json"), JSON.stringify({ permissions: { allow: [] } }));
    refreshConfigCopy(user, home, process.platform);
    // A process saved "Allow always" into the copy; the next start drops it.
    writeFileSync(copy, JSON.stringify({ permissions: { allow: ["Shell(rm)"] } }));
    expect(refreshConfigCopy(user, home, process.platform)?.permissions).toEqual({ allow: [] });
    expect(JSON.parse(readFileSync(copy, "utf8")).permissions).toEqual({ allow: [] });
    rmSync(join(user, "cli-config.json"));
    expect(refreshConfigCopy(user, home, process.platform)).toBeNull();
    expect(existsSync(copy)).toBe(false);
  });
});
