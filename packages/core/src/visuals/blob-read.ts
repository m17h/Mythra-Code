// `blob.read` (protocol.md §4.4): how clients get an image's bytes or a large visual's content,
// over the authenticated connection and never by a file path. Only blobs something still
// references are served; the MIME type is the one their owner stored them under.
import { notFound } from "../engine/errors.ts";
import type { BlobStore } from "../store/blobs.ts";
import type { Store } from "../store/store.ts";

const PAGE = 4 * 1024 * 1024;

export async function readBlob(
  store: Store,
  blobs: BlobStore,
  p: { digest: string; offset?: number; length?: number },
): Promise<{ dataBase64: string; size: number; mime: string }> {
  const ref = await store.get<{ mime: string | null }>(
    "SELECT mime FROM blob_refs WHERE digest = ? ORDER BY mime IS NULL LIMIT 1",
    [p.digest],
  );
  if (!ref) throw notFound("blob", p.digest);
  const r = await blobs.readRange(p.digest, p.offset ?? 0, p.length ?? PAGE).catch(() => null);
  if (!r) throw notFound("blob", p.digest);
  return {
    dataBase64: r.data.toString("base64"),
    size: r.size,
    mime: ref.mime ?? "application/octet-stream",
  };
}
