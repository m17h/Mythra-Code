// macOS ignores case like Windows does; Relay compared paths there with case, so a skills folder
// spelled two ways counted twice while project-config took it for one.
import { join } from "node:path";
import { expect, it } from "vitest";
import { isWithin, sameName, samePath } from "./paths.ts";

it("ignores case where the default file system does, and nowhere else", () => {
  const [a, b] = [join("/Users/Me", ".claude", "Skills"), join("/users/me", ".claude", "skills")];
  for (const [platform, same] of [
    ["win32", true],
    ["darwin", true],
    ["linux", false],
  ] as const) {
    expect(samePath(a, b, platform)).toBe(same);
    expect(sameName("Claude.md", "CLAUDE.md", platform)).toBe(same);
  }
  // Not for Linux: Node's own `relative` ignores case where this runs on Windows.
  expect(isWithin(join(a, "x"), b, "darwin")).toBe(true);
  expect(isWithin(join(a, "..skills"), a)).toBe(true);
  expect(isWithin(join(a, "..", "other"), a)).toBe(false);
});
