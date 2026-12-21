// Orders a folder's files for what the user typed after `@`, case-insensitively: the file's own
// name before its folders, a run of the typed letters before scattered ones, and then the shorter
// path. Predictable on purpose: the file you named comes first.

/** A path prepared once per listing, so each keystroke only compares. */
export interface RankEntry {
  path: string;
  lower: string;
  /** Where the file's own name starts in `lower`. */
  name: number;
}

export function rankEntries(paths: readonly string[]): RankEntry[] {
  return paths.map((path) => {
    const lower = path.toLowerCase();
    return { path, lower, name: lower.lastIndexOf("/") + 1 };
  });
}

function subsequence(s: string, q: string, from: number): boolean {
  let at = from;
  for (const ch of q) {
    at = s.indexOf(ch, at);
    if (at < 0) return false;
    at++;
  }
  return true;
}

/** Higher is better; 0 is no match. */
function tier(e: RankEntry, q: string): number {
  const name = e.lower.slice(e.name);
  if (name === q) return 6;
  if (name.startsWith(q)) return 5;
  if (name.includes(q)) return 4;
  if (e.lower.includes(q)) return 3;
  if (subsequence(e.lower, q, e.name)) return 2;
  return subsequence(e.lower, q, 0) ? 1 : 0;
}

const depth = (e: RankEntry) => e.lower.split("/").length;
const byPath = (a: RankEntry, b: RankEntry) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Best first. An empty query lists the top-level files first, then by path. */
export function rankFiles(entries: readonly RankEntry[], query: string): RankEntry[] {
  const q = query.toLowerCase().replaceAll("\\", "/");
  if (!q) return [...entries].sort((a, b) => depth(a) - depth(b) || byPath(a, b));
  const scored: { e: RankEntry; t: number }[] = [];
  for (const e of entries) {
    const t = tier(e, q);
    if (t > 0) scored.push({ e, t });
  }
  scored.sort((a, b) => b.t - a.t || a.e.path.length - b.e.path.length || byPath(a.e, b.e));
  return scored.map((s) => s.e);
}
