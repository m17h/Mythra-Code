// Today's spend reaches a window that's already open: the summary was only in the `usage` topic's
// first answer, so the sidebar kept the figure it had when the app connected.
import type { engine } from "@mythra/core";
import type { UsageSummary } from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

let h: FeatureHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it("sends the summary again when a run on an API key is billed", async () => {
  const f = await FeatureHarness.start({
    codex: {
      turns: [
        {
          steps: [
            { op: "usage", input: 1200, output: 340 },
            { op: "end", status: "completed" },
          ],
        },
      ],
    },
  });
  h = f;
  const sent: UsageSummary[] = [];
  let sub: engine.Subscription | null = null;
  const wake = () => {
    for (const x of sub?.take() ?? []) {
      if (x.kind !== "delta") continue;
      for (const o of x.ops) {
        if (o.op === "upsert" && o.ref.type === "usageSummary") sent.push(o.value as UsageSummary);
      }
    }
  };
  const opened = await f.engine.subscribe("usage", {}, { wake });
  sub = opened.subscription;

  await f.thread(await f.project(), "codex", "go");
  await until(() => sent.some((s) => s.today.billing === "apiKey" && s.today.inputTokens === 1200));
});
