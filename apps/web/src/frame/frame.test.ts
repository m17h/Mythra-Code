import type { EntityOf } from "@mythra/client";
import { describe, expect, it } from "vitest";
import { frameLayout, peekHolds, toggleSidebar } from "./layout.ts";
import { createPrefsStore, MAX_DRAWERS, PREFS_KEY, parsePrefs, withDrawer } from "./prefs.ts";
import { deskMoved } from "./threads.ts";

// The reference windows from layout.md: sidebar 256, Agents 280 (1024, 1280) or 336 (1920).
const at = (
  width: number,
  o: { agents?: boolean; sidebar?: boolean; peek?: boolean; layer?: boolean } = {},
) =>
  frameLayout({
    width,
    sidebarOpen: o.sidebar ?? true,
    agentsOpen: o.agents ?? false,
    peek: o.peek ?? false,
    sidebarW: 256,
    agentsW: width >= 1600 ? 336 : 280,
    convMin: 520,
    layerMin: o.layer ? 560 : 0,
  });

describe("the conversation keeps 520 px (rule 4)", () => {
  it("matches layout.md's table at the reference windows", () => {
    expect(at(1280, { agents: true })).toMatchObject({
      sidebar: "open",
      agents: "docked",
      convW: 744,
    });
    expect(at(1280)).toMatchObject({ sidebar: "open", convW: 1024 });
    expect(at(1920, { agents: true })).toMatchObject({ sidebar: "open", convW: 1328 });
    expect(at(1920)).toMatchObject({ convW: 1664 });
    // 1024 with Agents open: the sidebar steps aside rather than squeezing the chat.
    expect(at(1024, { agents: true })).toMatchObject({
      sidebar: "closed",
      steppedAside: true,
      convW: 744,
    });
    expect(at(1024)).toMatchObject({ sidebar: "open", convW: 768 });
  });

  it("never leaves the conversation under 520 px at any width", () => {
    for (let w = 520; w <= 2560; w += 7) {
      for (const agents of [true, false]) {
        const l = at(w, { agents });
        expect(l.agents === "over" || l.convW >= 520).toBe(true);
      }
    }
  });

  it("lays the Agents panel over the conversation below 800 px instead of pushing it", () => {
    expect(at(790, { agents: true }).agents).toBe("over");
    expect(at(800, { agents: true }).agents).toBe("docked");
  });

  it("steps the sidebar aside for Settings around 800 px, where it squeezed the form", () => {
    expect(at(800).sidebar).toBe("open");
    expect(at(800, { layer: true }).sidebar).toBe("closed");
    expect(at(800, { layer: true, peek: true }).sidebar).toBe("peek");
    expect(at(816, { layer: true }).sidebar).toBe("open");
    expect(at(1024, { layer: true, agents: true })).toEqual(at(1024, { agents: true }));
  });

  it("peeks the sidebar when it has no room, and toggles back", () => {
    const narrow = at(1024, { agents: true });
    const peeked = toggleSidebar(narrow, { sidebarOpen: true, peek: false });
    expect(peeked).toEqual({ sidebarOpen: true, peek: true });
    expect(at(1024, { agents: true, peek: true }).sidebar).toBe("peek");
    expect(toggleSidebar(at(1024, { agents: true, peek: true }), peeked).peek).toBe(false);
    // With room, the toggle closes and opens it for real.
    expect(toggleSidebar(at(1280), { sidebarOpen: true, peek: false }).sidebarOpen).toBe(false);
    expect(
      toggleSidebar(at(1280, { sidebar: false }), { sidebarOpen: false, peek: false }),
    ).toEqual({ sidebarOpen: true, peek: false });
  });

  // A peek at 800 px was still on after the window had been wide, so Settings opened under it.
  it.each([true, false])("forgets a peek once there's room, not the choice (open: %s)", (open) => {
    let state = { sidebarOpen: open, peek: false };
    const resize = (width: number) => {
      const layout = at(width, { layer: true, sidebar: state.sidebarOpen, peek: state.peek });
      state = { ...state, peek: peekHolds(layout, state.peek) };
      return layout;
    };
    expect(resize(800).sidebar).toBe("closed");
    state = toggleSidebar(resize(800), state);
    expect(resize(800).sidebar).toBe("peek");
    expect(resize(1600).sidebar).toBe(open ? "open" : "closed");
    expect(resize(800).sidebar).toBe("closed");
  });
});

describe("remembered frame state", () => {
  it("starts with the sidebar shown and Agents hidden, and survives a restart", () => {
    const disk = new Map<string, string>();
    const storage = {
      getItem: (k: string) => disk.get(k) ?? null,
      setItem: (k: string, v: string) => void disk.set(k, v),
    };
    const first = createPrefsStore(storage);
    expect(first.get()).toMatchObject({ sidebarOpen: true, agentsOpen: false });
    first.set((p) => ({ ...p, agentsOpen: true, sidebarW: 300 }));
    first.set((p) => withDrawer(p, "thr_A", { open: true, tab: "run" }));
    const restarted = createPrefsStore(storage);
    expect(restarted.get()).toMatchObject({
      agentsOpen: true,
      sidebarW: 300,
      drawers: { thr_A: { open: true, tab: "run" } },
    });
  });

  it("falls back to defaults on unreadable or hostile values", () => {
    expect(parsePrefs("{not json").agentsOpen).toBe(false);
    const bad = parsePrefs(
      JSON.stringify({ sidebarOpen: "yes", agentsW: -4, drawerH: "big", drawers: { a: 3 } }),
    );
    expect(bad).toMatchObject({ sidebarOpen: true, agentsW: null, drawerH: null, drawers: {} });
    const blocked = createPrefsStore({
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    blocked.set((p) => ({ ...p, agentsOpen: true }));
    expect(blocked.get().agentsOpen).toBe(true);
    expect(PREFS_KEY).toMatch(/v1$/);
  });

  it("caps per-thread drawer memory, dropping the oldest", () => {
    let p = parsePrefs(null);
    for (let i = 0; i < MAX_DRAWERS + 5; i++)
      p = withDrawer(p, `t${i}`, { open: true, tab: "run" });
    p = withDrawer(p, "t10", { open: false, tab: "run" });
    const ids = Object.keys(p.drawers);
    expect(ids).toHaveLength(MAX_DRAWERS);
    expect(ids).not.toContain("t0");
    expect(ids.at(-1)).toBe("t10");
  });
});

describe("a Desk change re-reads only the projects it moved in", () => {
  it("names the projects with an entry that came, went or changed, and no other", () => {
    const entry = (id: string, projectId: string) =>
      ({ id, projectId, kind: "running" }) as unknown as EntityOf<"deskEntry">;
    const [a, b, c] = [entry("a", "one"), entry("b", "two"), entry("c", "three")];
    expect([...deskMoved([], [a, b])]).toEqual(["one", "two"]);
    expect([...deskMoved([a, b], [b, a])]).toEqual([]);
    expect([...deskMoved([a, b, c], [{ ...a }, b])]).toEqual(["one", "three"]);
  });
});
