// What each kind of visual is called and how it's labelled, and the list of every visual in a thread
// in order, for the full-size view's "2 of 5" stepping (round 3.2 ia.md §1).
import { splitFencedVisuals } from "../../visuals/index.ts";
import type { IconName } from "../icons.tsx";
import type { ItemOf, Row } from "../rows.ts";
import { olderVersion } from "./versions.ts";

export type GalleryEntry =
  | {
      key: string;
      type: "visual";
      kind: string;
      title: string;
      /** The `mythra_show` item, when the visual is one; fenced blocks carry their content. */
      item?: ItemOf<"visual">;
      /** Every version of it that is here, when there are several (VisualRow.tsx). */
      versions?: readonly ItemOf<"visual">[] | undefined;
      content?: string;
    }
  | { key: string; type: "image"; item: ItemOf<"image"> };

const KIND: Record<string, { icon: IconName; label: string; lang: string }> = {
  html: { icon: "code", label: "Page", lang: "HTML" },
  svg: { icon: "image", label: "Drawing", lang: "SVG" },
  mermaid: { icon: "diagram", label: "Diagram", lang: "Mermaid" },
  chart: { icon: "chart", label: "Chart", lang: "JSON" },
};

export const kindIcon = (kind: string): IconName => KIND[kind]?.icon ?? "image";
export const kindLabel = (kind: string): string => KIND[kind]?.label ?? "Visual";

/** "Chart · kB", "Page · HTML": the kind and one fact. */
export function visualMeta(kind: string, content: string | undefined): string {
  if (kind === "chart" && content) {
    try {
      const spec = JSON.parse(content) as { unit?: unknown; type?: unknown };
      const fact = typeof spec.unit === "string" && spec.unit ? spec.unit : spec.type;
      if (typeof fact === "string") return `Chart · ${fact}`;
    } catch {
      // Unreadable specs say so when drawn.
    }
  }
  const k = KIND[kind];
  return k ? `${k.label} · ${k.lang}` : "Visual";
}

const IMAGE_LABEL: Record<string, { icon: IconName; label: string }> = {
  generated: { icon: "sparkle", label: "Generated image" },
  screenshot: { icon: "camera", label: "Screenshot" },
};

export const imageIcon = (item: ItemOf<"image">): IconName =>
  IMAGE_LABEL[item.source]?.icon ?? "image";
export const imageTitle = (item: ItemOf<"image">): string =>
  item.title ?? item.alt ?? IMAGE_LABEL[item.source]?.label ?? "Image";

/** "Screenshot · 1440 × 900". */
export function imageMeta(item: ItemOf<"image">): string {
  const label = IMAGE_LABEL[item.source]?.label ?? "Image";
  return item.width && item.height ? `${label} · ${item.width} × ${item.height}` : label;
}

/** A fenced block's title: an HTML page's own <title>, or what kind of thing it is. */
export function fencedTitle(kind: string, content: string): string {
  if (kind === "html") {
    const t = /<title>([^<]{1,120})<\/title>/i.exec(content)?.[1]?.trim();
    if (t) return t;
  }
  return kindLabel(kind);
}

const fencedCache = new WeakMap<object, GalleryEntry[]>();

function fencedOf(item: ItemOf<"assistant">): GalleryEntry[] {
  const hit = fencedCache.get(item);
  if (hit) return hit;
  const out: GalleryEntry[] = [];
  if (item.text.includes("```") || item.text.includes("~~~")) {
    splitFencedVisuals(item.text).forEach((seg, si) => {
      if (seg.type !== "visual") return;
      out.push({
        key: `${item.id}:${si}`,
        type: "visual",
        kind: seg.kind,
        title: fencedTitle(seg.kind, seg.content),
        content: seg.content,
      });
    });
  }
  fencedCache.set(item, out);
  return out;
}

/** Where `key` is in the gallery, as itself: an older version opens in the place of the newest. */
export function inGallery(
  gallery: readonly GalleryEntry[],
  key: string,
): { index: number; entry: GalleryEntry } | null {
  for (const [index, entry] of gallery.entries()) {
    if (entry.key === key) return { index, entry };
    if (entry.type !== "visual") continue;
    const older = entry.versions?.find((v) => v.id === key) ?? olderVersion(entry.item, key);
    if (older)
      return {
        index,
        entry: { ...entry, key, item: older, title: older.title, kind: older.kind },
      };
  }
  return null;
}

/** Every visual and image in the thread, in timeline order. Keys match the inline frames'. */
export function galleryOf(rows: readonly Row[]): GalleryEntry[] {
  const out: GalleryEntry[] = [];
  for (const row of rows) {
    if (row.kind === "visual")
      out.push({
        key: row.item.id,
        type: "visual",
        kind: row.item.kind,
        title: row.item.title,
        item: row.item,
        versions: row.versions,
      });
    else if (row.kind === "image") out.push({ key: row.item.id, type: "image", item: row.item });
    else if (row.kind === "text") out.push(...fencedOf(row.item));
  }
  return out;
}
