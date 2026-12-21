// The import hook for what bulk cleanup removed (protocol.md §5.3b, PLAN M7.1). Removal keeps the
// rows (a project in state `removed`, a thread with `removedAt`), so the record survives restarts;
// an importer asks here before it brings anything in, and leaves out what the user removed.
import { resolve } from "node:path";
import type { Store } from "../../store/store.ts";

/** Something an import is about to bring in: a project by its folder, a thread by its origin. */
export type ImportCandidate =
  | { kind: "project"; path: string }
  /** `origin`: the id the importer records on each thread it makes (`importedFrom`). */
  | { kind: "thread"; origin: string };

const samePath = (a: string, b: string) =>
  process.platform === "win32"
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);

/** True when the user removed it from Mythra: an import must leave it out, never bring it back. */
export async function removedBefore(store: Store, c: ImportCandidate): Promise<boolean> {
  if (c.kind === "project") {
    const rows = await store.all<{ path: string }>(
      "SELECT path FROM projects WHERE state = 'removed'",
    );
    return rows.some((r) => samePath(r.path, c.path));
  }
  const row = await store.get(
    `SELECT 1 FROM threads WHERE json_extract(doc, '$.importedFrom') = ?
       AND json_extract(doc, '$.removedAt') IS NOT NULL`,
    [c.origin],
  );
  return row !== undefined;
}
