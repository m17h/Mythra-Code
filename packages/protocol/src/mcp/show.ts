// `mythra_show` (decisions/0007, PLAN M3.21): an agent shows Morgan a chart, a diagram, an HTML page
// or a picture inside the conversation. The engine attaches it to the caller's running turn.
import { z } from "zod";
import { ChartSpec, ImageSource, VISUAL_LIMITS, VisualCheckFacts } from "../entities/visuals.ts";
import { ItemId } from "../ids.ts";

const PAYLOADS = ["html", "svg", "mermaid", "chart", "imagePath"] as const;

export const ShowInput = z
  .strictObject({
    title: z
      .string()
      .min(1)
      .max(VISUAL_LIMITS.titleChars)
      .describe("A short title, shown when the user points at it."),
    html: z
      .string()
      .min(1)
      .max(VISUAL_LIMITS.htmlBytes)
      .optional()
      .describe(
        "An HTML fragment or page: inline CSS and JS, no network; project images by path. Plain HTML " +
          "is already styled; use var(--…) colours so it fits light and dark.",
      ),
    svg: z.string().min(1).max(VISUAL_LIMITS.svgBytes).optional().describe("SVG markup."),
    mermaid: z
      .string()
      .min(1)
      .max(VISUAL_LIMITS.mermaidBytes)
      .optional()
      .describe("Mermaid diagram source."),
    chart: ChartSpec.optional().describe(
      "A chart: {type: bar|line|area|pie|doughnut, labels: [...], series: [{name, values: [...]}]," +
        " xLabel?, yLabel?, unit?, stacked?, horizontal?}. One value per label.",
    ),
    imagePath: z
      .string()
      .min(1)
      .max(4_096)
      .optional()
      .describe(
        "A PNG, JPEG, GIF or WebP file in your working folder, e.g. a screenshot you took.",
      ),
    imageSource: ImageSource.exclude(["toolResult"])
      .optional()
      .describe("For imagePath: screenshot, generated or file (default)."),
    caption: z.string().max(VISUAL_LIMITS.textChars).optional(),
    height: z
      .int()
      .min(40)
      .max(4_000)
      .optional()
      .describe(
        "The height to hold while it draws, in pixels. Rarely needed: it's then as tall as its content.",
      ),
    replaces: ItemId.optional().describe(
      "The itemId of a page you showed in this thread: this becomes its new version, in its place. " +
        "The user can still open the older ones.",
    ),
    check: z
      .enum(["current", "light", "dark"])
      .optional()
      .describe(
        "Also send you a picture of how it came out, with its size and script errors: in the mode the " +
          "user has on (current), or in light or dark. Costs about 300 to 1,500 tokens.",
      ),
  })
  .superRefine((a, ctx) => {
    const given = PAYLOADS.filter((k) => a[k] !== undefined);
    if (given.length !== 1) {
      ctx.addIssue({
        code: "custom",
        message: `Give exactly one of ${PAYLOADS.join(", ")} (got ${given.length ? given.join(", ") : "none"}).`,
      });
    }
    if (a.imageSource !== undefined && a.imagePath === undefined) {
      ctx.addIssue({ code: "custom", path: ["imageSource"], message: "needs imagePath" });
    }
    for (const k of ["check", "replaces"] as const) {
      if (a[k] !== undefined && a.imagePath !== undefined) {
        ctx.addIssue({ code: "custom", path: [k], message: "is for pages, not an image file" });
      }
    }
  });
export type ShowArgs = z.output<typeof ShowInput>;

export const ShowResult = z.object({
  shown: z.literal(true),
  itemId: ItemId,
  kind: z.enum(["html", "svg", "mermaid", "chart", "image"]),
  bytes: z.int().min(0),
  /** With `replaces`: which version it is now. */
  version: z.int().min(2).optional(),
  /** What this turn has left before the per-turn limits. */
  remaining: z.object({ items: z.int().min(0), bytes: z.int().min(0) }),
  /** What to put right in it: things it asks the web for, which won't load. */
  notes: z.array(z.string()).optional(),
  /** With `check`: how it came out (the picture is beside this), or why there's no picture. */
  check: z.union([VisualCheckFacts, z.object({ failed: z.string() })]).optional(),
});
export type ShowResult = z.infer<typeof ShowResult>;
