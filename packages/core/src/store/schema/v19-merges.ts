// The merge that was under way when a snapshot was taken: the commits merged in, "" for none. Null on a
// snapshot from before this version, and on one that isn't a turn's: nobody looked. Undo calls a merge
// off only when it's certain that a turn it undoes began it (undo/merge.ts).
export const V19_MERGES = `
ALTER TABLE snapshots ADD COLUMN merging TEXT;
`;
