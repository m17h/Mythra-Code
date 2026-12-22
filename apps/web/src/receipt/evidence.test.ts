// The checks a Receipt shows. The bug this guards: after Re-run, the old result still standing
// there, or a run that says nothing about the attempt now (stopped, of the base, from before the
// Receipt) taking its place. The Inbox goes by the same rule (core's review.ts).
import type { EntityOf } from "@mythra/client";
import { expect, it } from "vitest";
import { runsNow } from "./evidence.ts";

type CheckRun = EntityOf<"checkRun">;
const run = (id: string, checkId: string, minute: number | null, over: Partial<CheckRun> = {}) =>
  ({
    id,
    checkId,
    target: "attempt",
    status: "passed",
    ...(minute === null ? {} : { endedAt: `2026-12-21T10:${minute}:00.000Z` }),
    ...over,
  }) as CheckRun;
const receipt = { checkRunIds: ["own"], createdAt: "2026-12-21T10:30:00.000Z" } as Parameters<
  typeof runsNow
>[0];
const own = run("own", "lint", 31, { status: "failed" });

it.each<[string, CheckRun, string[]]>([
  ["run again", run("again", "lint", 40), ["again"]],
  ["running again", run("again", "lint", null, { status: "running" }), ["again"]],
  ["stopped", run("again", "lint", 40, { status: "cancelled" }), ["own"]],
  ["run on the base", run("again", "lint", 40, { target: "base" }), ["own"]],
  ["of a check pinned later", run("new", "test", 40), ["own", "new"]],
  ["from before the Receipt", run("old", "test", 20), ["own"]],
])("shows one result per check: %s", (_, other, shown) => {
  expect(runsNow(receipt, [other, own]).map((r) => r.id)).toEqual(shown);
});
