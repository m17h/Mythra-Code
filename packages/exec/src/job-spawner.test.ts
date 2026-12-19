// exec → mythra-spawn end to end, with the real helper binary. Runs only on Windows and only when a
// helper built from the current source is in the shared Cargo target (or MYTHRA_SPAWN_BIN names one).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createJobSpawner } from "./spawner.ts";

const SOURCE_DIR = fileURLToPath(
  new URL("../../../apps/desktop/mythra-spawn/src", import.meta.url),
);

/** The helper binary, or why the test can't use one. */
function findHelper(): { bin: string } | { skip: string } {
  if (process.platform !== "win32") return { skip: "--raw-args is Windows-only" };
  if (process.env.MYTHRA_SPAWN_BIN) return { bin: process.env.MYTHRA_SPAWN_BIN };
  // The same default as scripts/cargo-env.mjs (packages can't import scripts/).
  const target =
    process.env.CARGO_TARGET_DIR ??
    path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
      "mythra-dev",
      "cargo-target",
    );
  const built = ["debug", "release"]
    .map((p) => path.join(target, p, "mythra-spawn.exe"))
    .filter((f) => existsSync(f))
    .map((f) => ({ f, mtime: statSync(f).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0];
  const rebuild =
    "run `cargo build -p mythra-spawn` in apps/desktop with CARGO_TARGET_DIR from scripts/cargo-env.mjs";
  if (!built) return { skip: `mythra-spawn isn't built: ${rebuild}` };
  // The target is shared with other checkouts, so an older build can't be trusted to match.
  const newestSource = Math.max(
    ...readdirSync(SOURCE_DIR).map((f) => statSync(path.join(SOURCE_DIR, f)).mtimeMs),
  );
  if (built.mtime < newestSource)
    return { skip: `mythra-spawn is older than its source: ${rebuild}` };
  return { bin: built.f };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

describe("createJobSpawner with mythra-spawn", () => {
  // quirk: PLATFORM-008
  it("runs a user-typed cmd.exe line verbatim: &&, quotes, %VAR% and the exit code", async (ctx) => {
    const helper = findHelper();
    if ("skip" in helper) return ctx.skip(helper.skip);
    const dir = mkdtempSync(path.join(os.tmpdir(), "mythra-exec-job-"));
    dirs.push(dir);
    mkdirSync(path.join(dir, "sub dir"));

    const p = createJobSpawner({ binary: helper.bin }).spawn({
      command: { kind: "shell", line: `cd "sub dir" && cd && echo "%MYTHRA_RAW_TEST%" && exit 7` },
      cwd: dir,
      env: { ...process.env, MYTHRA_RAW_TEST: "a & b" },
    });
    let out = "";
    p.onStdout((c) => {
      out += c.toString();
    });
    p.onStderr((c) => {
      out += c.toString();
    });
    const exit = await p.exited;

    // Re-quoted, cmd would see `\"cd \"sub dir\"...` and fail; unexpanded, the line has no `a & b`.
    expect(out).toContain(`${path.basename(dir)}\\sub dir\r\n`);
    expect(out).toContain(`"a & b"`);
    expect(exit).toEqual({ kind: "exit", code: 7, signal: null });
  });
});
