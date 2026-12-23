// Listing a provider's models can start its CLI, which takes seconds. The list detection reads is what the
// first new thread gets: a second start left its chips blank after the first-run setup.
import type { ProviderAdapter } from "@mythra/provider-kit";
import { createFakeAdapter, createProcessLauncher } from "@mythra/provider-kit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAdapterProviderPort } from "./providers.ts";

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());

/** A provider whose every look and list is one start of its CLI, held open until `answer`. */
function slowProvider() {
  const starts: string[] = [];
  const held: (() => void)[] = [];
  let running = 0;
  let most = 0;
  const start = async (what: string) => {
    starts.push(what);
    most = Math.max(most, ++running);
    await new Promise<void>((r) => held.push(r));
    running--;
  };
  const fake = createFakeAdapter({ script: { turns: [] } });
  let listed = 0;
  const adapter: ProviderAdapter = {
    ...fake,
    detect: async (ctx) => {
      await start("detect");
      return fake.detect(ctx);
    },
    models: async () => {
      await start("models");
      return [{ id: `m${++listed}`, label: "M", default: true }];
    },
  };
  const port = createAdapterProviderPort({
    adapters: { claude: adapter },
    launcher: createProcessLauncher(),
    env: {},
  });
  /** Lets every start finish, the ones they lead to as well, until `done` is. */
  const answer = async <T>(done: Promise<T>): Promise<T> => {
    let over = false;
    const end = () => {
      over = true;
    };
    done.then(end, end);
    while (!over) {
      for (const release of held.splice(0)) release();
      await new Promise((r) => setImmediate(r));
    }
    return done;
  };
  const models = async () => (await port.models?.("claude"))?.map((m) => m.id);
  return { port, starts, answer, models, most: () => most };
}

it("answers from the list detection read, asked during it or right after", async () => {
  const { port, starts, answer, models } = slowProvider();
  const during = [port.refresh(), models(), models()] as const;
  expect((await answer(Promise.all(during))).slice(1)).toEqual([["m1"], ["m1"]]);
  expect(await models()).toEqual(["m1"]);
  expect(starts).toEqual(["detect", "models"]);

  // Once it's old, everyone who asks shares one new read.
  vi.setSystemTime(Date.now() + 61_000);
  expect(await answer(Promise.all([models(), models()]))).toEqual([["m2"], ["m2"]]);
  expect(starts).toEqual(["detect", "models", "models"]);
});

it("never looks at a provider twice at once, and looks again for what changed meanwhile", async () => {
  const { port, starts, answer, models, most } = slowProvider();
  const first = port.refresh();
  // "Check again", pressed twice while the first look runs.
  await answer(Promise.all([first, port.refresh("claude"), port.refresh("claude")]));
  expect(starts).toEqual(["detect", "models", "detect", "models"]);
  expect(await models()).toEqual(["m2"]);

  vi.setSystemTime(Date.now() + 61_000);
  await answer(Promise.all([models(), port.refresh("claude")]));
  expect(most()).toBe(1);
});
