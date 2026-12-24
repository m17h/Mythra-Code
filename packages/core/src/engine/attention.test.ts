// "Seen" is the engine's, so it has to outlive it: a restart neither brings back what the user has
// seen nor loses what they haven't.
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { Harness, until } from "./testing/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

it("lists finished work until the thread is seen, across restarts", async () => {
  h = await Harness.start({ turns: [turn().text("done").end()] });
  const { threadId } = await h.newThread(await h.project(), "Fix it");
  const inbox = async () => (await h.desk()).filter((e) => e.kind === "finished");
  await until(async () => (await inbox()).length === 1);
  await h.engine.settle();
  await h.crashAndRestart();
  expect(await inbox()).toMatchObject([{ threadId, bucket: 3, outcome: "completed" }]);

  const before = (await h.thread(threadId)).thread;
  await h.ok("thread.seen", { threadId });
  expect(await inbox()).toEqual([]);
  expect((await h.thread(threadId)).thread).toEqual(before);
  await h.crashAndRestart();
  expect(await inbox()).toEqual([]);
});
