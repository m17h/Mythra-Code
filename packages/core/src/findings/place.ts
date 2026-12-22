// Where findings stand on their attempt's newest Receipt (lifecycle.md §9.5). It only reads, and it
// asks Git, so never in a lane: the follower writes what it answers, Request changes only uses it.
import type { Finding } from "@mythra/protocol";
import { gitCheckout, parsePatch, snap, snapshotFolder } from "../engine/diffs.ts";
import { notFound } from "../engine/errors.ts";
import type { EnginePorts, GitPort } from "../engine/ports.ts";
import { loadThread } from "../engine/rows.ts";
import type { Store } from "../store/store.ts";
import { followNew, followOld } from "./lines.ts";
import type { OpenFinding, PlacedFinding } from "./records.ts";

export interface PlaceHost {
  readonly store: Store;
  readonly ports: Pick<EnginePorts, "git">;
  log(message: string, err?: unknown): void;
}

type Place = Pick<Finding, "path" | "startLine" | "endLine" | "quote">;

/** One that Git can't place now stays where it was: it's still listed, and tried again later. */
export async function placeOnNewest(
  host: PlaceHost,
  open: readonly OpenFinding[],
): Promise<PlacedFinding[]> {
  /** What changed between two trees: the same for every finding written on one Receipt. */
  const since = new Map<string, ReturnType<GitPort["diff"]>>();
  const placed: PlacedFinding[] = [];
  for (const o of open) {
    const { finding: f, receipt } = o;
    // One on no line has nothing to follow: it's about the attempt as it goes on.
    if (f.receiptId === receipt.id || o.anchor.lines.length === 0) {
      placed.push({ ...f, receiptId: receipt.id });
      continue;
    }
    try {
      const place =
        o.anchor.side === "new" ? await inFiles(host, o, since) : await removed(host, o);
      const { outdated: _, ...rest } = f;
      const now = place ?? { outdated: true };
      placed.push({ ...rest, ...now, receiptId: receipt.id });
    } catch (err) {
      host.log(`the lines of ${f.id} couldn't be followed`, err);
      placed.push(f);
    }
  }
  return placed;
}

/** Lines of the attempt's files: where every change since put them, the file's own name included. */
async function inFiles(
  host: PlaceHost,
  { anchor, receipt }: OpenFinding,
  since: Map<string, ReturnType<GitPort["diff"]>>,
): Promise<Place | null> {
  const { git } = host.ports;
  const folder = await folderOf(host.store, receipt.threadId);
  const key = `${folder}\n${anchor.tree}\n${receipt.tree}`;
  const diff = since.get(key) ?? git.diff(folder, anchor.tree, receipt.tree);
  since.set(key, diff);
  const file = (await diff).files.find((f) => (f.oldPath ?? f.path) === anchor.path);
  const path = file?.path ?? anchor.path;
  const p = await git.filePatch(folder, anchor.tree, receipt.tree, path, 0, anchor.path);
  // Past the cut of a huge patch, what's left would be placed wrong.
  if (p.binary || p.truncated) return null;
  const place = followNew(anchor, parsePatch(p.patch).hunks);
  return place && { path, ...place };
}

/** Lines the attempt removed: still a finding's own while its diff removes them. */
async function removed(host: PlaceHost, { anchor, receipt }: OpenFinding): Promise<Place | null> {
  const base = await snap(host.store, receipt.baseSnapshotId);
  const file = receipt.files.find((f) => (f.from ?? f.path) === anchor.path);
  if (!file || base.tree !== anchor.tree) return null;
  const folder = await folderOf(host.store, receipt.threadId);
  const { git } = host.ports;
  const p = await git.filePatch(folder, base.tree, receipt.tree, file.path, 3, file.from);
  const place = followOld(anchor, parsePatch(p.patch).hunks);
  return place && { path: file.path, ...place };
}

/** A folder to read an attempt's snapshots in. */
export async function folderOf(store: Store, threadId: string): Promise<string> {
  const thread = await loadThread(store, threadId);
  if (!thread) throw notFound("thread", threadId);
  return snapshotFolder(store, thread, await gitCheckout(store, thread));
}
