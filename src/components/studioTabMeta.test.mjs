import test from "node:test";
import assert from "node:assert/strict";
import { studioDestinationMeta, STUDIO_SECTION_META, STUDIO_TAB_META } from "./studioTabMeta.ts";
import { TOOL_ACTIONS } from "./CommandPalette.tsx";
import { STUDIO_DESTINATIONS, STUDIO_TAB_IDS, migrateStudioTab, resolveStudioDestination } from "../lib/studioTabs.ts";
import { TOOL_SHORTCUTS, LISTED_TOOL_SHORTCUTS } from "../lib/toolShortcuts.ts";

test("every palette Tools entry uses the strip's name and icon, tools first (Opus R6 D2)", () => {
  assert.deepEqual(TOOL_ACTIONS.map(([id]) => id), STUDIO_DESTINATIONS);
  for (const [id, label, detail, icon] of TOOL_ACTIONS) {
    assert.equal(label, studioDestinationMeta(id).label, `${id} label`);
    assert.equal(icon, studioDestinationMeta(id).icon, `${id} icon`);
    assert.ok(detail.length > 0, `${id} has a description`);
  }
});

test("the tab strip has six tools and every former tab keeps its shortcut", () => {
  assert.deepEqual(STUDIO_TAB_IDS, ["changes", "pulls", "git", "files", "terminal", "agents"]);
  for (const id of STUDIO_DESTINATIONS) assert.ok(resolveStudioDestination(id), `${id} still opens somewhere`);
  assert.equal(new Set(STUDIO_DESTINATIONS).size, STUDIO_DESTINATIONS.length);
  // ⌥⌘1–6 are the strip's six tools, in strip order; 7–0 are unlisted aliases.
  assert.deepEqual(TOOL_SHORTCUTS.slice(0, LISTED_TOOL_SHORTCUTS), STUDIO_TAB_IDS);
  assert.equal(TOOL_SHORTCUTS.length, 10);
  for (const id of TOOL_SHORTCUTS) assert.ok(resolveStudioDestination(id), `${id} opens somewhere`);
});

test("the former Checkpoints and Worktree tabs land on their sections", () => {
  assert.equal(migrateStudioTab("checkpoints"), "changes");
  assert.equal(migrateStudioTab("worktrees"), "git");
  assert.deepEqual(resolveStudioDestination("checkpoints"), { tab: "changes", section: "checkpoints" });
  assert.deepEqual(resolveStudioDestination("worktrees"), { tab: "git", section: "worktree" });
  assert.deepEqual(resolveStudioDestination("files"), { tab: "files" });
  assert.deepEqual(resolveStudioDestination("review"), { tab: "changes" });
  assert.deepEqual(resolveStudioDestination("actions"), { tab: "terminal", section: "tasks" });
  assert.deepEqual(resolveStudioDestination("usage"), { tab: "agents", section: "context" });
  assert.deepEqual(resolveStudioDestination("skills"), { tab: "agents", section: "capabilities" });
  assert.equal(migrateStudioTab("tools"), "terminal");
  assert.equal(resolveStudioDestination("nope"), null);
  for (const [id, meta] of Object.entries(STUDIO_SECTION_META)) assert.equal(resolveStudioDestination(id)?.tab, meta.tab, `${id} opens in ${meta.tab}`);
  assert.equal(Object.keys(STUDIO_TAB_META).length, STUDIO_TAB_IDS.length);
});
