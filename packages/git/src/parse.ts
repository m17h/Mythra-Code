// Parsers for Git's NUL-delimited output.
// quirk: GIT-007
// Output stays raw bytes split on NUL and is never trimmed: an unstaged entry starts with a space,
// paths may end in spaces or hold newlines, and some aren't valid UTF-8 (decoded lossily for
// display, but every entry is still counted).

/** Split on NUL; the single trailing terminator, if any, doesn't produce an empty field. */
export function splitNul(buf: Uint8Array): Buffer[] {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < b.length; i++) {
    if (b[i] === 0) {
      parts.push(b.subarray(start, i));
      start = i + 1;
    }
  }
  if (start < b.length) parts.push(b.subarray(start));
  return parts;
}

export interface StatusEntry {
  /** Index status letter (`?` for untracked). */
  index: string;
  /** Working-tree status letter. */
  worktree: string;
  path: string;
  origPath?: string;
}

/** `git status --porcelain=v1 -z` */
export function parseStatusZ(buf: Uint8Array): StatusEntry[] {
  const parts = splitNul(buf);
  const entries: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i] as Buffer;
    if (rec.length < 4) continue;
    const index = String.fromCharCode(rec[0] as number);
    const worktree = String.fromCharCode(rec[1] as number);
    const entry: StatusEntry = { index, worktree, path: rec.subarray(3).toString("utf8") };
    if (index === "R" || index === "C" || worktree === "R" || worktree === "C") {
      const orig = parts[++i];
      if (orig) entry.origPath = orig.toString("utf8");
    }
    entries.push(entry);
  }
  return entries;
}

export interface WorktreeRecord {
  path: string;
  head: string | null;
  /** Full ref, e.g. `refs/heads/mythra/x`; null when detached. */
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

/** `git worktree list --porcelain -z`: attributes separated by NUL, records by an empty field. */
export function parseWorktreeList(buf: Uint8Array): WorktreeRecord[] {
  const records: WorktreeRecord[] = [];
  let cur: WorktreeRecord | null = null;
  for (const field of splitNul(buf)) {
    if (field.length === 0) {
      if (cur) records.push(cur);
      cur = null;
      continue;
    }
    const text = field.toString("utf8");
    const space = text.indexOf(" ");
    const key = space === -1 ? text : text.slice(0, space);
    const value = space === -1 ? "" : text.slice(space + 1);
    if (key === "worktree") {
      if (cur) records.push(cur);
      cur = {
        path: value,
        head: null,
        branch: null,
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      };
      continue;
    }
    if (!cur) continue;
    if (key === "HEAD") cur.head = /^0+$/.test(value) ? null : value;
    else if (key === "branch") cur.branch = value;
    else if (key === "bare") cur.bare = true;
    else if (key === "detached") cur.detached = true;
    else if (key === "locked") cur.locked = true;
    else if (key === "prunable") cur.prunable = true;
  }
  if (cur) records.push(cur);
  return records;
}
