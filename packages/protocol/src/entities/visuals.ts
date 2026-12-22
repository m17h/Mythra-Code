// Visuals and images in the conversation (decisions/0007, protocol.md §5.5a). A visual is agent-made
// HTML, SVG, Mermaid or a chart spec that clients render only inside a sandboxed frame; an image is a
// raster picture the engine stored as a blob. Both are timeline items of the turn that made them.
import { z } from "zod";
import { ItemId, ThreadId } from "../ids.ts";
import { BlobRef } from "../primitives.ts";

const KiB = 1024;
const MiB = 1024 * KiB;

/**
 * Size limits the engine enforces (and clients may rely on). Content up to `inlineBytes` rides in
 * the item itself; anything larger is a blob the client reads with `blob.read`, so a thread
 * snapshot's last 100 items stay far below the 4 MiB frame (§3.3).
 */
export const VISUAL_LIMITS = {
  inlineBytes: 16 * KiB,
  htmlBytes: 512 * KiB,
  svgBytes: 512 * KiB,
  mermaidBytes: 64 * KiB,
  chartBytes: 256 * KiB,
  chartPoints: 20_000,
  imageBytes: 10 * MiB,
  /** Project pictures inside a page: each, together and how many. They come on top of the page's own size. */
  pageImageBytes: 2 * MiB,
  pageImagesBytes: 5 * MiB,
  pageImages: 20,
  /** Visuals and images together, per turn. */
  perTurnItems: 24,
  perTurnBytes: 40 * MiB,
  titleChars: 200,
  textChars: 2_000,
} as const;

export const VisualKind = z.enum(["html", "svg", "mermaid", "chart"]);
export type VisualKind = z.infer<typeof VisualKind>;

/**
 * Which visual this is a newer version of. Every version is an item of its own, so the older ones stay
 * readable; clients show the newest where the others were (protocol.md §5.5a).
 */
export const VisualUpdate = z.object({
  /** The first version: what all of them share. */
  of: ItemId,
  /** 2 for the first update. */
  version: z.int().min(2),
  /** The version right before this one. */
  replaces: ItemId,
});
export type VisualUpdate = z.infer<typeof VisualUpdate>;

/** The MIME type a visual's content is stored under. */
export const VISUAL_MIME: Record<VisualKind, string> = {
  html: "text/html",
  svg: "image/svg+xml",
  mermaid: "text/vnd.mermaid",
  chart: "application/json",
};

/**
 * A chart, small enough for an agent to write by hand. `labels` are the x-axis categories (pie and
 * doughnut: the slices); each series has one value per label (`null` leaves a gap). Pie and
 * doughnut take exactly one series.
 *
 * ```json
 * { "type": "bar", "labels": ["main", "PR"], "yLabel": "ms",
 *   "series": [{ "name": "p50", "values": [120, 95] }, { "name": "p95", "values": [340, 210] }] }
 * ```
 */
export const ChartSpec = z
  .strictObject({
    type: z.enum(["bar", "line", "area", "pie", "doughnut"]),
    labels: z.array(z.string().max(200)).min(1).max(2_000),
    series: z
      .array(
        z.strictObject({
          name: z.string().max(200),
          values: z.array(z.number().nullable()).max(2_000),
        }),
      )
      .min(1)
      .max(20),
    xLabel: z.string().max(200).optional(),
    yLabel: z.string().max(200).optional(),
    /** Appended to values in tooltips and ticks, e.g. "ms" or "%". */
    unit: z.string().max(40).optional(),
    stacked: z.boolean().optional(),
    horizontal: z.boolean().optional(),
  })
  .superRefine((c, ctx) => {
    c.series.forEach((s, i) => {
      if (s.values.length !== c.labels.length) {
        ctx.addIssue({
          code: "custom",
          path: ["series", i, "values"],
          message: `has ${s.values.length} values for ${c.labels.length} labels`,
        });
      }
    });
    if ((c.type === "pie" || c.type === "doughnut") && c.series.length !== 1) {
      ctx.addIssue({ code: "custom", path: ["series"], message: `${c.type} takes one series` });
    }
    const points = c.series.reduce((n, s) => n + s.values.length, 0);
    if (points > VISUAL_LIMITS.chartPoints) {
      ctx.addIssue({
        code: "custom",
        path: ["series"],
        message: `has ${points} values; the limit is ${VISUAL_LIMITS.chartPoints}`,
      });
    }
  });
export type ChartSpec = z.infer<typeof ChartSpec>;

/**
 * Where a picture came from. `toolResult`: an image a provider tool returned (Read, a browser tool).
 * `attachment`: an image the user attached to their message (`blob.put`), shown after it.
 */
export const ImageSource = z.enum(["generated", "screenshot", "toolResult", "file", "attachment"]);
export type ImageSource = z.infer<typeof ImageSource>;

/** Raster formats only: SVG is markup and is shown as a visual, inside the sandbox. */
export const ImageMime = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export type ImageMime = z.infer<typeof ImageMime>;

/**
 * Images the user attaches to a message (`blob.put`, protocol.md §4.3). The engine checks the bytes
 * themselves (PNG, JPEG, GIF or WebP; never SVG) and stores each image once, by its sha256.
 */
export const ATTACHMENT_LIMITS = {
  imageBytes: 6 * MiB,
  perMessage: 10,
} as const;

/**
 * A picture of a page as it came out, for the agent that made it (`mythra_show`'s `check`). It costs
 * the agent about a token per 750 pixels, so it's one column wide and cut at a height.
 */
export const VISUAL_CHECK = {
  width: 720,
  height: 1_600,
  /** How long the engine waits for a window to draw it. */
  waitMs: 15_000,
  pngBytes: 4 * MiB,
  messages: 10,
  messageChars: 500,
} as const;

export const VisualMode = z.enum(["light", "dark"]);
export type VisualMode = z.infer<typeof VisualMode>;

/** Engine → every connected client: draw this once more, out of sight, and picture it. */
export const VisualCheckAsk = z.object({
  checkId: z.string().min(1),
  threadId: ThreadId,
  kind: VisualKind,
  title: z.string(),
  /** Inline when small, a blob when not, as in the item. */
  content: z.string().optional(),
  blob: BlobRef.optional(),
  /** Unset: the mode the app is in. */
  mode: VisualMode.optional(),
});
export type VisualCheckAsk = z.infer<typeof VisualCheckAsk>;

const CheckMessages = z.array(z.string().max(VISUAL_CHECK.messageChars)).max(VISUAL_CHECK.messages);

/** How the page came out: what the picture shows, and what went wrong in it. */
export const VisualCheckFacts = z.object({
  mode: VisualMode,
  /** The page's own size in CSS pixels; the picture can be cut or scaled. */
  width: z.int().min(1),
  height: z.int().min(0),
  /** The picture stops before the page does. */
  cut: z.boolean(),
  blank: z.boolean(),
  /** Script errors, `console.error` and `console.warn`, oldest first. */
  errors: CheckMessages,
  /** What the page asked the network for and didn't get. */
  blocked: CheckMessages,
});
export type VisualCheckFacts = z.infer<typeof VisualCheckFacts>;
