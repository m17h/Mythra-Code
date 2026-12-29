// The credits left on a provider's key, on the `usage` topic (M3.34): read when the topic opens (the
// sidebar shows them, 0025), when the Usage page asks and after each turn on that provider ends, never
// for another provider's turn and never before anything asks; asks during a read share one more read, so the number shown is never older than
// the last ask; a failed read says "unavailable" (null) and never keeps the last number.
import type { ProviderCredits, ThreadSnapshot } from "@mythra/protocol";
import type { CreditsReport } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

let h: FeatureHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** A credits source whose reads each wait until the test answers them. */
function heldCredits() {
  const reads: ((r: CreditsReport | Error) => void)[] = [];
  const source = {
    read: () =>
      new Promise<CreditsReport | null>((resolve, reject) => {
        reads.push((r) => (r instanceof Error ? reject(r) : resolve(r)));
      }),
  };
  return { reads, source };
}

async function shown(f: FeatureHarness): Promise<ProviderCredits[]> {
  const s = (await f.engine.snapshot("usage", {})).snapshot as { credits?: ProviderCredits[] };
  return s.credits ?? [];
}

async function turnDone(f: FeatureHarness, threadId: string): Promise<void> {
  await until(async () => {
    const s = (await f.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
    return s.turns.some((t) => t.status === "completed");
  });
}

describe("credits on the usage topic", () => {
  it("are read when the topic opens and when asked, and asks during a read share one more", async () => {
    const c = heldCredits();
    const f = await FeatureHarness.start({ credits: c.source });
    h = f;
    // The UI finds them by capability: only the provider with a credits source has one.
    expect(f.host.ports.providers.info("codex")?.capabilities.credits).toBe(true);
    expect(f.host.ports.providers.info("claude")?.capabilities.credits).toBeUndefined();
    expect(c.reads).toHaveLength(0);
    expect(await shown(f)).toEqual([]);
    await until(() => c.reads.length === 1);
    await f.ok("usage.refreshCredits", {});
    await f.ok("usage.refreshCredits", {});
    c.reads[0]?.({ remainingUsd: 12.5, bound: "account" });
    await until(() => c.reads.length === 2);
    c.reads[1]?.({ remainingUsd: 4.25, bound: "key", resets: "monthly" });
    const last = await until(async () => (await shown(f)).find((x) => x.remainingUsd === 4.25));
    expect(last).toEqual({
      provider: "codex",
      remainingUsd: 4.25,
      bound: "key",
      resets: "monthly",
      readAt: expect.any(String),
    });
    // Another window opened the topic each time `shown` looked: what's fresh isn't read again.
    expect(c.reads).toHaveLength(2);
  });

  it("are read after a turn on their provider ends, and a failed read says unavailable", async () => {
    const c = heldCredits();
    const f = await FeatureHarness.start({ credits: c.source });
    h = f;
    const projectId = await f.project();
    await f.ok("usage.refreshCredits", {});
    await until(() => c.reads.length === 1);
    c.reads[0]?.({ remainingUsd: 12.5, bound: "account" });
    await until(async () => (await shown(f)).length === 1);

    // A turn on a provider without credits reads nothing.
    const claude = await f.thread(projectId, "claude", "go");
    await turnDone(f, claude.threadId);
    expect(c.reads).toHaveLength(1);

    // A turn on the provider reads again; the read fails, so no number stays.
    const codex = await f.thread(projectId, "codex", "go");
    await until(() => c.reads.length === 2);
    c.reads[1]?.(new Error("OpenRouter's key details didn't load (HTTP 502)"));
    const failed = await until(async () => (await shown(f)).find((x) => x.remainingUsd === null));
    expect(failed).toEqual({ provider: "codex", remainingUsd: null, readAt: expect.any(String) });
    await turnDone(f, codex.threadId);
    expect(c.reads).toHaveLength(2);
  });
});
