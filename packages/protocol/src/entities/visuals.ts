// Visuals and images in the conversation (decisions/0007, protocol.md §5.5a). A visual is agent-made
// HTML, SVG, Mermaid or a chart spec that clients render only inside a sandboxed frame; an image is a
// raster picture the engine stored as a blob. Both are timeline items of the turn that made them.
import { z } from "zod";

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
  /** Visuals and images together, per turn. */
  perTurnItems: 24,
  perTurnBytes: 40 * MiB,
  titleChars: 200,
  textChars: 2_000,
} as const;

export const VisualKind = z.enum(["html", "svg", "mermaid", "chart"]);
export type VisualKind = z.infer<typeof VisualKind>;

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
