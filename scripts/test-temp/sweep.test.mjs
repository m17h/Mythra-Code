// The sweep deletes folders in the user's temp folder, so this guards what it must leave alone.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MARKER, PREFIX, sweep } from "./sweep.mjs";

const HOUR = 60 * 60_000;

it("removes only old folders of runs that are gone, and never follows a link", async () => {
  const parent = mkdtempSync(join(tmpdir(), "mythra-sweep-"));
  const folder = (name, { hours = 5, pid = "" } = {}) => {
    const dir = join(parent, name);
    mkdirSync(join(dir, "inside"), { recursive: true });
    writeFileSync(join(dir, MARKER), String(pid));
    const at = new Date(Date.now() - hours * HOUR);
    return { dir, age: () => utimesSync(dir, at, at) };
  };
  try {
    const outside = folder("outside");
    const old = folder(`${PREFIX}old`);
    symlinkSync(outside.dir, join(old.dir, "link"), "junction");
    const recent = folder(`${PREFIX}recent`, { hours: 1 });
    const watching = folder(`${PREFIX}watching`, { pid: process.pid });
    const other = folder("mythra-work-old");
    for (const f of [outside, old, recent, watching, other]) f.age();
    const link = join(parent, `${PREFIX}link`);
    symlinkSync(outside.dir, link, "junction");

    await sweep(parent);

    expect(existsSync(old.dir)).toBe(false);
    for (const f of [recent, watching, other, outside]) expect(existsSync(f.dir)).toBe(true);
    expect(existsSync(join(outside.dir, "inside"))).toBe(true);
    expect(existsSync(link)).toBe(true);
  } finally {
    rmSync(parent, { recursive: true, force: true, maxRetries: 5 });
  }
});
