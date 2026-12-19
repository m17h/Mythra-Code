import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isGitError } from "./errors.ts";
import { checkoutLeaseKey, resolveRealPath, toChildPath } from "./paths.ts";
import { removeTempDirs, tempDir } from "./test-repo.ts";

afterAll(removeTempDirs);

describe("paths", () => {
  // quirk: PLATFORM-009
  it("strips verbatim prefixes before a path reaches Git", () => {
    expect(toChildPath("\\\\?\\C:\\work\\repo")).toBe("C:\\work\\repo");
    expect(toChildPath("\\\\?\\UNC\\server\\share\\x")).toBe("\\\\server\\share\\x");
    expect(toChildPath("C:\\plain")).toBe("C:\\plain");
  });

  it("gives a checkout reached through a junction the same lease key", async () => {
    const dir = tempDir();
    const real = path.join(dir, "real", "checkout");
    mkdirSync(real, { recursive: true });
    const link = path.join(dir, "link");
    symlinkSync(path.join(dir, "real"), link, process.platform === "win32" ? "junction" : "dir");
    const viaLink = await checkoutLeaseKey(path.join(link, "checkout"));
    expect(viaLink).toBe(await checkoutLeaseKey(real));
    expect(viaLink).not.toContain(`${path.sep}link${path.sep}`);
  });

  // quirk: PLATFORM-010
  it.runIf(process.platform === "win32")("refuses network paths before touching them", async () => {
    for (const p of ["\\\\server\\share\\repo", "//server/share", "\\\\?\\UNC\\server\\share"]) {
      const e = await resolveRealPath(p).catch((err: unknown) => err);
      expect(isGitError(e, "network-path")).toBe(true);
    }
  });
});
