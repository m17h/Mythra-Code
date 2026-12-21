// A made-up Mythra Code 1.x data folder for the UI dev harness (M7.1), so Settings › Old data and
// imported threads have something to show. Synthetic, like the tests' fixtures: never real data.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { v1ChatsPath, v1DbPath } from "@mythra/import-v1";
import { writeV1Fixture } from "@mythra/import-v1/testing";

const DAY = 24 * 60 * 60_000;

const say = (id: string, role: "user" | "assistant", text: string, timelineOrder: number) => ({
  id,
  role,
  text,
  timelineOrder,
});

/** Writes the sample 1.x folder under `run` and returns it. */
export function writeV1Sample(run: string): string {
  const dir = join(run, "v1-data");
  if (existsSync(v1DbPath(dir))) return dir;
  const garden = join(run, "v1-projects", "garden-planner");
  mkdirSync(garden, { recursive: true });
  const now = Date.now();
  writeV1Fixture(dir, {
    projects: [
      { id: "p-garden", name: "garden-planner", path: garden, pinned: true },
      { id: "p-old", name: "old-landing-page", path: join(run, "v1-projects", "old-landing-page") },
    ],
    threads: [
      {
        id: "0b7d8c1e-5f2a-4c39-9d61-3e8f2a7b4c10",
        cwd: garden,
        name: "Frost dates per region",
        provider: "claude",
        updatedAt: now - 3 * DAY,
        transcript: {
          messages: [
            say("m1", "user", "Add last-frost dates per region to the planting calendar.", 1),
            say(
              "m2",
              "assistant",
              "Added a `frostDates` table keyed by region and used it to shift each sowing window. The calendar now starts after the last expected frost.",
              4,
            ),
          ],
          activities: [
            {
              id: "a1",
              kind: "file",
              title: "src/calendar.ts",
              status: "completed",
              timelineOrder: 2,
            },
            { id: "a2", kind: "command", title: "npm test", status: "completed", timelineOrder: 3 },
          ],
        },
      },
      {
        id: "t-garden-codex",
        cwd: garden,
        name: "Dark mode for the seed list",
        provider: "openai",
        updatedAt: now - 6 * DAY,
      },
      {
        id: "t-chat-soil",
        cwd: v1ChatsPath(dir),
        name: "Soil pH for blueberries",
        provider: "cursor",
        updatedAt: now - 2 * DAY,
        transcript: {
          messages: [
            say("c1", "user", "What soil pH do blueberries need?", 1),
            say("c2", "assistant", "Blueberries like acidic soil, around pH 4.5 to 5.5.", 2),
          ],
        },
      },
      {
        id: "t-old-hero",
        cwd: join(run, "v1-projects", "old-landing-page"),
        name: "Hero section copy",
        provider: "openai",
        archived: true,
        updatedAt: now - 40 * DAY,
      },
      { id: "t-sub", cwd: garden, parentThreadId: "t-garden-codex", provider: "openai" },
      { id: "t-scratch", cwd: join(run, "somewhere-else"), name: "Scratch", provider: "openai" },
    ],
    state: {
      "kiwi.scheduledTasks": [{ id: "s1" }],
      "kiwi.threadWorktrees": { "t-garden-codex": {}, "t-old-hero": {} },
    },
  });
  return dir;
}
