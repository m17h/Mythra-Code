// quirk: PLATFORM-005
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { askShell, mergePath } from "./login-env.ts";

it("puts the login shell's PATH first and drops what isn't a folder", () => {
  const own = "/opt/homebrew/bin:/usr/bin::relative";
  expect(mergePath(own, "/usr/bin:/sbin")).toBe("/opt/homebrew/bin:/usr/bin:/sbin");
});

it.skipIf(process.platform === "win32")(
  "hears a shell that greets first and leaves something running, and gives up on one that hangs",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "mythra-login-"));
    const shell = (name: string, body: string) => {
      const file = join(dir, name);
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
      return file;
    };
    const busy = shell("busy", 'echo "Welcome /back"; PATH=/mine:/usr/bin; sleep 60 & eval "$2"');
    expect(await askShell(busy)).toBe("/mine:/usr/bin");
    expect(await askShell(shell("asks", "echo update?; sleep 60"), 200)).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  },
);
