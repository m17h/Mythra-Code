// Plan limits kept in the store (M3.37): after a restart, the last values show at once with the
// time the provider reported them, instead of a blank until the next read; and the start reads
// again. A failed read never clears them.
import type { ProviderLimit } from "@mythra/protocol";
import type { LimitsReport } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

let h: FeatureHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function shown(f: FeatureHarness): Promise<ProviderLimit[]> {
  const s = (await f.engine.snapshot("usage", {})).snapshot as { limits?: ProviderLimit[] };
  return s.limits ?? [];
}

it("kept limits survive a restart and show at once with their age; the start reads again", async () => {
  const later = new Date(Date.now() + 3 * 3_600_000).toISOString();
  let answer = async (): Promise<LimitsReport | null> => ({
    kind: "snapshot",
    windows: [
      { window: "5h", usedPercent: 38, resetsAt: later },
      { window: "weekly Fable", usedPercent: 0, resetsAt: later },
    ],
  });
  let reads = 0;
  const f = await FeatureHarness.start({
    limits: {
      read: () => {
        reads += 1;
        return answer();
      },
      subscribe: () => () => {},
    },
  });
  h = f;
  const before = await until(async () => {
    const l = await shown(f);
    return l.length === 2 ? l : null;
  });
  expect(before.map((l) => `${l.window}:${l.usedPercent}`)).toEqual(["5h:38", "weekly Fable:0"]);
  expect(before.every((l) => l.asOf !== undefined)).toBe(true);

  answer = () => Promise.reject(new Error("the provider is offline"));
  await f.restart();
  // Before the start's read answers (it fails here), the kept values show, dated as reported.
  expect(await shown(f)).toEqual(before);
  await until(() => f.errors.some((e) => e.message.includes("plan limits failed")));
  expect(reads).toBe(2);
  expect(await shown(f)).toEqual(before);
});
