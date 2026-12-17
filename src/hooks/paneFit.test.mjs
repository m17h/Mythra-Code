import test from "node:test";
import assert from "node:assert/strict";
import { PANE_BOUNDS, STAGE_MIN_WIDTH, dockFitMax, fittedDockWidth, paneFit, reviewWideFit, sidebarCrowdsDock, toolsNeedOverlay } from "./usePaneResize.ts";

// Sol R5 B02: a saved 650px Tools on a window that can't give it that much.
const crowded = { windowWidth: 1440, scale: 1, sidebarWidth: 280 };

test("a saved Tools width is drawn narrower so the chat keeps its minimum", () => {
  const drawn = fittedDockWidth(650, crowded);
  assert.ok(drawn < 650);
  assert.ok(1440 - 280 - drawn >= STAGE_MIN_WIDTH, `chat ${1440 - 280 - drawn}`);
  assert.ok(drawn >= PANE_BOUNDS.dock.min);
});

test("the saved width comes back on a window with room for it", () => {
  assert.equal(fittedDockWidth(650, { windowWidth: 1920, scale: 1, sidebarWidth: 280 }), 650);
  assert.equal(fittedDockWidth(650, { windowWidth: 1600, scale: 1, sidebarWidth: 280 }), 650);
});

test("every supported window and scale keeps the chat usable or tucks the sidebar", () => {
  for (const windowWidth of [900, 1024, 1280, 1440, 1920]) {
    for (const scale of [0.8, 1, 1.25, 1.5]) {
      for (const saved of [340, 420, 650, 760]) {
        const shell = windowWidth / scale;
        // Tools floats over the stage where even 340 beside it won't fit.
        if (toolsNeedOverlay(windowWidth, scale)) continue;
        const tuck = sidebarCrowdsDock({ windowWidth, scale, sidebarWidth: 280 }, saved);
        const sidebarWidth = tuck ? 0 : 280;
        const drawn = fittedDockWidth(saved, { windowWidth, scale, sidebarWidth });
        // Where even the narrowest dock can't leave the minimum, the chat still
        // gets everything beyond that narrowest dock.
        const chat = shell - sidebarWidth - drawn;
        assert.ok(chat >= Math.min(STAGE_MIN_WIDTH, shell - PANE_BOUNDS.dock.min), `${windowWidth}@${scale} saved ${saved}: chat ${chat}`);
        assert.ok(drawn <= saved);
      }
    }
  }
});

test("01 P20: one fit rule from 900px up", () => {
  const sizes = { sidebar: 280, dock: 420 };
  const open = { sidebarOpen: true, dockOpen: true };
  // 1260 = 280 + 560 + 420: everything docked.
  assert.deepEqual(paneFit(1260, 1, sizes, open), { sidebarCrowded: false, dockMax: 420 });
  // Below that the sidebar tucks and the dock takes what the stage leaves.
  assert.equal(paneFit(1259, 1, sizes, open).sidebarCrowded, true);
  assert.equal(paneFit(1000, 1, sizes, open).dockMax, 440);
  assert.equal(paneFit(900, 1, sizes, open).dockMax, PANE_BOUNDS.dock.min);
  assert.equal(toolsNeedOverlay(900, 1), false);
  // A narrower shell (UI scale, or a browser window) floats Tools over the stage.
  assert.equal(toolsNeedOverlay(1024, 1.25), true);
  assert.equal(sidebarCrowdsDock({ windowWidth: 1024, scale: 1.25, sidebarWidth: 280 }), false);
  // A saved wide dock shrinks toward 420 before the sidebar tucks.
  assert.equal(sidebarCrowdsDock({ windowWidth: 1300, scale: 1, sidebarWidth: 280 }, 700), false);
  assert.equal(dockFitMax({ windowWidth: 1300, scale: 1, sidebarWidth: 280 }), 460);
  // Tools closed: nothing tucks.
  assert.equal(paneFit(900, 1, sizes, { sidebarOpen: true, dockOpen: false }).sidebarCrowded, false);
});

test("wide review leaves a strip of chat sized to the window", () => {
  const roomy = reviewWideFit({ shellWidth: 1440, mainLeft: 260, mainWidth: 1180 });
  assert.equal(roomy.strip, 240);
  assert.equal(roomy.width, 940);
  const small = reviewWideFit({ shellWidth: 1024, mainLeft: 260, mainWidth: 764 });
  assert.ok(small.strip < 240 && small.strip >= 96);
  assert.equal(small.width, 1024 - 260 - small.strip);
  assert.equal(reviewWideFit({ shellWidth: 2560, mainLeft: 260, mainWidth: 2300 }).width, 1180);
});
