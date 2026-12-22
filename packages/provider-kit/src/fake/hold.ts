import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FakeStep } from "./script.ts";

/**
 * A step a fake turn stays at until the test calls `release`. A sleep that is long enough on a busy
 * PC makes the test slow on a quiet one, and a busier PC still outlasts it.
 */
export function hold(): { step: FakeStep; release(): void } {
  const file = join(tmpdir(), `mythra-hold-${randomUUID()}`);
  writeFileSync(file, "");
  return { step: { op: "hold", file }, release: () => rmSync(file, { force: true }) };
}
