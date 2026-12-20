// The bytes behind visuals and images, read once per digest and shared by the inline item and the
// full-size view. Rows unmount as they scroll away (virtualization); these caches keep scrolling back
// from reading a blob again. Images are shown from blob: URLs of a checked raster type only, never
// opened as documents (protocol §5.5a).
import { type MythraClient, readBlob, readBlobText } from "@mythra/client";
import { useEffect, useState } from "react";
import { useClient } from "../../data/hooks.ts";
import type { ItemOf } from "../rows.ts";

const RASTER: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const IMAGE_MAX = 48;
const TEXT_MAX = 64;

export interface ImageBytes {
  url: string;
  blob: Blob;
}

/** Least recently used last; the oldest entry leaves when the map passes `max`. */
function remember<T>(
  map: Map<string, Promise<T>>,
  key: string,
  make: () => Promise<T>,
  max: number,
) {
  const hit = map.get(key);
  if (hit) {
    map.delete(key);
    map.set(key, hit);
    return { value: hit, evicted: undefined };
  }
  const value = make();
  map.set(key, value);
  value.catch(() => map.delete(key));
  let evicted: Promise<T> | undefined;
  if (map.size > max) {
    const [oldest, p] = map.entries().next().value ?? [];
    if (oldest) {
      map.delete(oldest);
      evicted = p;
    }
  }
  return { value, evicted };
}

const images = new Map<string, Promise<ImageBytes>>();
const texts = new Map<string, Promise<string>>();

export function imageBytes(client: MythraClient, digest: string, mime: string) {
  const { value, evicted } = remember(
    images,
    digest,
    () =>
      readBlob(client, digest).then(({ bytes }) => {
        // Only the raster type the engine checked; anything else is refused, never guessed.
        if (!RASTER.has(mime)) throw new Error(`Unsupported image type ${mime}`);
        const blob = new Blob([bytes as BlobPart], { type: mime });
        return { blob, url: URL.createObjectURL(blob) };
      }),
    IMAGE_MAX,
  );
  // A displayed image keeps its decoded pixels after its URL is revoked.
  void evicted?.then(
    (b) => URL.revokeObjectURL(b.url),
    () => {},
  );
  return value;
}

type Loaded<T> = { value?: T; error?: string };
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function useImageBytes(item: ItemOf<"image">): Loaded<ImageBytes> {
  const client = useClient();
  const [state, setState] = useState<Loaded<ImageBytes> & { digest?: string }>({});
  const digest = item.blob.digest;
  useEffect(() => {
    let live = true;
    imageBytes(client, digest, item.mime).then(
      (value) => live && setState({ value, digest }),
      (err) => live && setState({ error: message(err), digest }),
    );
    return () => {
      live = false;
    };
  }, [client, digest, item.mime]);
  return state.digest === digest ? state : {};
}

/** A visual's source: inline in the item, or read from its blob when large. */
export function useVisualContent(item: ItemOf<"visual"> | undefined): Loaded<string> {
  const client = useClient();
  const digest = item && item.content === undefined ? item.blob?.digest : undefined;
  const [state, setState] = useState<Loaded<string> & { digest?: string }>({});
  useEffect(() => {
    if (!digest) return;
    let live = true;
    remember(texts, digest, () => readBlobText(client, digest), TEXT_MAX).value.then(
      (value) => live && setState({ value, digest }),
      (err) => live && setState({ error: message(err), digest }),
    );
    return () => {
      live = false;
    };
  }, [client, digest]);
  if (!item) return {};
  if (item.content !== undefined) return { value: item.content };
  if (!digest) return { error: "This visual has no content." };
  return state.digest === digest ? state : {};
}

/** Copies an image to the clipboard as PNG, the one image type every clipboard takes. */
export async function copyImage(blob: Blob): Promise<void> {
  let png = blob;
  if (blob.type !== "image/png") {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't copy"))), "image/png"),
    );
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/** A file name for saving an image. */
export function imageFileName(item: ItemOf<"image">, title: string): string {
  const ext = item.mime.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
  return item.blob.name ?? `${title.replace(/[^\w-]+/g, "-").toLowerCase()}.${ext}`;
}
