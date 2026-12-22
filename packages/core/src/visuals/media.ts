// Visual and image items: content storage, the per-turn budget, and the step that adds the item and
// its blob reference together (decisions/0007, PLAN M3.21). An item's blob is referenced by
// `blob_refs` (owner "item") in the same transaction as the item row, so blob GC keeps it exactly as
// long as the item exists; a blob written for a refused item is unreferenced and GC takes it.
import { Buffer } from "node:buffer";
import {
  type BlobRef,
  type ImageSource,
  type Item,
  type TurnId,
  VISUAL_LIMITS,
  VISUAL_MIME,
  type VisualKind,
  type VisualUpdate,
} from "@mythra/protocol";
import { parseDoc } from "../engine/rows.ts";
import type { ThreadStep } from "../engine/view.ts";
import type { BlobStore } from "../store/blobs.ts";
import { blobRef } from "../store/blobs.ts";
import type { Store } from "../store/store.ts";
import { type SniffedImage, sniffImage } from "./sniff.ts";

export const BLOB_OWNER = "item";

/** A visual's content as the item holds it: inline when small, a blob when not. */
export interface StoredContent {
  content?: string;
  blob?: BlobRef;
  size: number;
}

export async function storeVisualContent(
  blobs: BlobStore,
  kind: VisualKind,
  text: string,
): Promise<StoredContent> {
  const size = Buffer.byteLength(text, "utf8");
  if (size <= VISUAL_LIMITS.inlineBytes) return { content: text, size };
  const stored = await blobs.put(text);
  return { blob: { digest: stored.digest, size: stored.size, mime: VISUAL_MIME[kind] }, size };
}

export type StoredImage =
  { ok: true; blob: BlobRef; image: SniffedImage } | { ok: false; message: string };

/** Checks the bytes are a raster image within the size limit, then stores them. */
export async function storeImage(blobs: BlobStore, bytes: Uint8Array): Promise<StoredImage> {
  if (bytes.byteLength > VISUAL_LIMITS.imageBytes) {
    return {
      ok: false,
      message: `The image is ${bytes.byteLength} bytes; the limit is ${VISUAL_LIMITS.imageBytes}.`,
    };
  }
  const image = sniffImage(bytes);
  if (!image) return { ok: false, message: "That isn't a PNG, JPEG, GIF or WebP image." };
  const stored = await blobs.put(bytes);
  return { ok: true, blob: { digest: stored.digest, size: stored.size, mime: image.mime }, image };
}

export interface TurnUsage {
  items: number;
  bytes: number;
}

/** What a turn's visuals and images already take up (the user's attachments don't count). */
export async function turnUsage(store: Store, turnId: TurnId): Promise<TurnUsage> {
  const row = await store.get<{ n: number; b: number }>(
    `SELECT count(*) AS n,
            coalesce(sum(coalesce(json_extract(doc, '$.size'), json_extract(doc, '$.blob.size'))), 0) AS b
       FROM items WHERE turn_id = ? AND type IN ('visual', 'image')
        AND coalesce(json_extract(doc, '$.source'), '') <> 'attachment'`,
    [turnId],
  );
  return { items: row?.n ?? 0, bytes: row?.b ?? 0 };
}

/** Null when `bytes` more fits this turn; otherwise why not. */
export function overTurnLimit(u: TurnUsage, bytes: number): string | null {
  if (u.items >= VISUAL_LIMITS.perTurnItems) {
    return `This turn already shows ${u.items} visuals and images, the most one turn can show.`;
  }
  if (u.bytes + bytes > VISUAL_LIMITS.perTurnBytes) {
    return (
      `This turn's visuals and images would reach ${u.bytes + bytes} bytes; the limit per turn ` +
      `is ${VISUAL_LIMITS.perTurnBytes}.`
    );
  }
  return null;
}

export const remaining = (u: TurnUsage, bytes: number) => ({
  items: Math.max(0, VISUAL_LIMITS.perTurnItems - u.items - 1),
  bytes: Math.max(0, VISUAL_LIMITS.perTurnBytes - u.bytes - bytes),
});

export type NewVisual = {
  title: string;
  kind: VisualKind;
  stored: StoredContent;
  height?: number | undefined;
  update?: VisualUpdate | undefined;
};

export type NewImage = {
  source: ImageSource;
  blob: BlobRef;
  image: SniffedImage;
  title?: string | undefined;
  alt?: string | undefined;
  caption?: string | undefined;
};

/**
 * What a new version of the visual `id` belongs to: any version of it will do, and the new one follows
 * the newest. Null when `id` isn't a visual of this thread.
 */
export async function nextVersion(
  store: Store,
  threadId: string,
  id: string,
): Promise<VisualUpdate | null> {
  const given = parseDoc<Item>(
    await store.get("SELECT doc FROM items WHERE id = ? AND thread_id = ? AND type = 'visual'", [
      id,
      threadId,
    ]),
  );
  if (given?.type !== "visual") return null;
  const of = given.update?.of ?? given.id;
  const newest = parseDoc<Item>(
    await store.get(
      `SELECT doc FROM items WHERE thread_id = ? AND type = 'visual'
          AND (id = ? OR json_extract(doc, '$.update.of') = ?) ORDER BY seq DESC LIMIT 1`,
      [threadId, of, of],
    ),
  );
  if (newest?.type !== "visual") return null;
  return { of, version: (newest.update?.version ?? 1) + 1, replaces: newest.id };
}

const clip = (s: string | undefined, max: number) =>
  s === undefined || s.length <= max ? s : `${s.slice(0, max - 1)}…`;

/** Adds the item in this step, with its blob reference in the same transaction. */
export function addMediaItem(
  s: ThreadStep,
  turnId: TurnId,
  m: { visual: NewVisual } | { image: NewImage },
): Item {
  let item: Item;
  if ("visual" in m) {
    const v = m.visual;
    item = s.addItem({
      type: "visual",
      turnId,
      title: clip(v.title, VISUAL_LIMITS.titleChars) ?? "",
      kind: v.kind,
      ...(v.stored.content === undefined ? {} : { content: v.stored.content }),
      ...(v.stored.blob ? { blob: v.stored.blob } : {}),
      size: v.stored.size,
      ...(v.height === undefined ? {} : { height: v.height }),
      ...(v.update ? { update: v.update } : {}),
    });
  } else {
    const i = m.image;
    const text = (k: "title" | "alt" | "caption", max: number) => {
      const v = clip(i[k]?.trim() || undefined, max);
      return v === undefined ? {} : { [k]: v };
    };
    item = s.addItem({
      type: "image",
      turnId,
      source: i.source,
      mime: i.image.mime,
      blob: i.blob,
      ...(i.image.width === undefined ? {} : { width: i.image.width, height: i.image.height }),
      ...text("title", VISUAL_LIMITS.titleChars),
      ...text("alt", VISUAL_LIMITS.textChars),
      ...text("caption", VISUAL_LIMITS.textChars),
    });
  }
  const blob = "blob" in item ? item.blob : undefined;
  if (blob) s.tx.write(blobRef(blob.digest, BLOB_OWNER, item.id, s.at, blob.mime));
  return item;
}
