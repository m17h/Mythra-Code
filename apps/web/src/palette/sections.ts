// The palette's list while you search: what matches by name, and what was said, each under its own
// heading. Both headings stay when nothing matches, so it's plain that both were searched.
import type { FoundMessages } from "./messages.tsx";
import { type Mark, type RankedGroup, rankPalette } from "./rank.ts";
import { GROUPS, type PaletteItem } from "./types.ts";

export interface Section {
  group: string;
  rows: readonly { item: PaletteItem; marks: readonly Mark[] }[];
  more: number;
  note?: string | undefined;
  waiting?: boolean;
}

/** Thread titles shown over the messages, so that some of those show without scrolling. */
const TITLES = 5;

export function paletteSections(
  items: readonly PaletteItem[],
  query: string,
  messages: FoundMessages | null,
  /** Why threads may be missing. */
  noThreads: string | undefined,
): Section[] {
  // Quotes keep words together in the messages; a title never has to match them.
  const groups = rankPalette(items, query.replace(/"/g, " "), {
    groups: GROUPS,
    limits: { Threads: messages ? TITLES : 30, Agents: 10 },
    // A command, a project or a section that matches as well as a thread title comes first.
    weights: { Actions: 1.1, Projects: 1.05, Settings: 1.05 },
  });
  const sections = groups.map(
    (g: RankedGroup<PaletteItem>): Section => ({ group: g.group, rows: g.items, more: g.more }),
  );
  if (!messages) return sections;
  let at = sections.findIndex((s) => s.group === "Threads");
  if (at < 0) {
    at = sections.length;
    const note = noThreads ?? "No thread titles match.";
    sections.push({ group: "Threads", rows: [], more: 0, note });
  }
  const rows = messages.items.map((item) => ({ item, marks: [] }));
  const { more, note, waiting } = messages;
  sections.splice(at + 1, 0, { group: "In conversations", rows, more, note, waiting });
  return sections;
}
