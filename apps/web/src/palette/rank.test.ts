import { describe, expect, it } from "vitest";
import { markParts, matchItem, type Rankable, rankPalette } from "./rank.ts";

const GROUPS = ["Threads", "Agents", "Actions", "Projects", "Settings"];
const OPTIONS = { groups: GROUPS, weights: { Actions: 1.1 }, limits: { Threads: 2 } };

const thread = (label: string, sub = "mythra-code"): Rankable => ({ group: "Threads", label, sub });
const action = (label: string, keywords?: string[]): Rankable => ({
  group: "Actions",
  label,
  keywords,
  suggested: true,
});

const top = (items: Rankable[], q: string) =>
  rankPalette(items, q, OPTIONS).flatMap((g) => g.items.map((r) => r.item.label));

describe("the palette's ranking", () => {
  it("puts the best match first even when it's in a later group", () => {
    // Groups keep their order with nothing typed, but a typed query must not bury the Inbox under
    // every thread that mentions it.
    const items = [
      thread("Inbox count is off by one"),
      thread("Move the inbox badge"),
      action("New thread"),
      action("Inbox"),
    ];
    expect(top(items, "inbox")[0]).toBe("Inbox");
    expect(top(items, "inbo")[0]).toBe("Inbox");
    // A command and a thread that match equally well: the command first.
    expect(top([thread("Settings"), action("Settings")], "settings")).toEqual([
      "Settings",
      "Settings",
    ]);
    expect(
      rankPalette([thread("Settings"), action("Settings")], "settings", OPTIONS)[0]?.group,
    ).toBe("Actions");
  });

  it("finds a thread by words in any order, across its title and its project", () => {
    const items = [
      thread("Fix the upload test", "mythra-code"),
      thread("Fix the upload test", "agent-relay"),
      thread("Queue entries survive a restart", "mythra-code"),
    ];
    const hits = rankPalette(items, "upload mythra", OPTIONS).flatMap((g) => g.items);
    expect(hits.map((h) => h.item.sub)).toEqual(["mythra-code"]);
    // Only the title's words are marked: the project matched on the second line.
    expect(hits[0]?.marks).toEqual([[8, 14]]);
  });

  it("matches initials, prefixes and word starts before letters inside words", () => {
    const items = [action("Show agents"), action("New thread"), action("Terminal")];
    // "age*nt*s" has the letters too, but "nt" means New thread.
    expect(top(items, "nt")[0]).toBe("New thread");
    expect(top(items, "ag")[0]).toBe("Show agents");
    // Initials of the words next to each other beat initials that skip words.
    expect(top([thread("Nobody asked about the flat test"), thread("Note taking")], "nt")).toEqual([
      "Note taking",
      "Nobody asked about the flat test",
    ]);
    // Letters strewn far apart inside words are noise, not a match.
    expect(matchItem("ab", { group: "Threads", label: "alpha crumb" })).toBeNull();
  });

  it("ignores case and accents, and marks the letters where they are", () => {
    const hit = matchItem("cafe", { group: "Threads", label: "Le Café menu" });
    expect(hit?.marks).toEqual([[3, 7]]);
    expect(markParts("Le Café menu", hit?.marks ?? [])).toEqual([
      { text: "Le ", mark: false },
      { text: "Café", mark: true },
      { text: " menu", mark: false },
    ]);
  });

  it("finds commands by the other words people use for them", () => {
    const items = [action("Inbox", ["desk", "requests"]), thread("Desk lamp shopping")];
    // The thread's title starts with the word, so it leads; the Inbox still answers to "desk".
    expect(top(items, "desk")).toEqual(["Desk lamp shopping", "Inbox"]);
  });

  it("shows only the suggested items with nothing typed, in group order", () => {
    const items = [
      { group: "Projects", label: "mythra-code", suggested: true },
      thread("Not suggested"),
      { ...thread("Recent"), suggested: true },
      action("New thread"),
    ];
    const groups = rankPalette(items, "  ", OPTIONS);
    expect(groups.map((g) => g.group)).toEqual(["Threads", "Actions", "Projects"]);
    expect(groups[0]?.items.map((r) => r.item.label)).toEqual(["Recent"]);
  });

  it("cuts a long group to its limit and counts the rest", () => {
    const items = ["Fix a", "Fix b", "Fix c", "Fix d"].map((l) => thread(l));
    const [threads] = rankPalette(items, "fix", OPTIONS);
    expect(threads?.items.map((r) => r.item.label)).toEqual(["Fix a", "Fix b"]);
    expect(threads?.more).toBe(2);
  });
});
