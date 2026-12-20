// `mythra_show` (decisions/0007, PLAN M3.21): the agent shows Morgan a chart, a diagram, an HTML page
// or a picture. It becomes a visual or image item of the caller's running turn. Content is checked
// and stored before the step; the step checks the turn is still the caller's and the per-turn
// budget, then adds the item with its blob reference. An image path is read only when its real
// path is inside the thread's checkout or the engine's attachment store.
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { VISUAL_LIMITS, type VisualKind } from "@mythra/protocol";
import type { ShowArgs, ShowResult } from "@mythra/protocol/mcp";
import {
  type AgentCaller,
  type DelegationCtx,
  requireRun,
  ToolError,
} from "../delegation/context.ts";
import { type ThreadStep, workDir } from "../engine/view.ts";
import {
  addMediaItem,
  type NewImage,
  type NewVisual,
  overTurnLimit,
  remaining,
  storeImage,
  storeVisualContent,
  turnUsage,
} from "./media.ts";
import { checkReadablePath } from "./paths.ts";

const MAX_BYTES: Record<VisualKind, number> = {
  html: VISUAL_LIMITS.htmlBytes,
  svg: VISUAL_LIMITS.svgBytes,
  mermaid: VISUAL_LIMITS.mermaidBytes,
  chart: VISUAL_LIMITS.chartBytes,
};

const SMALLER = "Make it smaller, split it, or say it in text.";

function visualText(a: ShowArgs): { kind: VisualKind; text: string } {
  if (a.html !== undefined) return { kind: "html", text: a.html };
  if (a.svg !== undefined) return { kind: "svg", text: a.svg };
  if (a.mermaid !== undefined) return { kind: "mermaid", text: a.mermaid };
  return { kind: "chart", text: JSON.stringify(a.chart) };
}

async function prepareImage(
  ctx: DelegationCtx,
  s: ThreadStep,
  a: ShowArgs & { imagePath: string },
): Promise<NewImage> {
  const dir = workDir(s.view);
  const check = await checkReadablePath(a.imagePath, {
    base: dir,
    roots: [dir, ctx.core.ports.blobs.root],
    maxBytes: VISUAL_LIMITS.imageBytes,
  });
  if (!check.ok) {
    const code =
      check.reason === "outside"
        ? "path_outside"
        : check.reason === "tooLarge"
          ? "visual_limit"
          : check.reason === "missing"
            ? "not_found"
            : "refused";
    throw new ToolError(
      code,
      check.message,
      check.reason === "outside"
        ? "Copy or save the image inside your working folder first."
        : undefined,
    );
  }
  const stored = await storeImage(ctx.core.ports.blobs, await readFile(check.real));
  if (!stored.ok) throw new ToolError("refused", stored.message);
  return {
    source: a.imageSource ?? "file",
    blob: stored.blob,
    image: stored.image,
    title: a.title,
    caption: a.caption,
  };
}

export async function show(ctx: DelegationCtx, c: AgentCaller, a: ShowArgs): Promise<ShowResult> {
  const turn = await requireRun(ctx, c);
  let visual: NewVisual | null = null;
  if (a.imagePath === undefined) {
    const { kind, text } = visualText(a);
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_BYTES[kind]) {
      throw new ToolError(
        "visual_limit",
        `This ${kind} is ${bytes} bytes; the limit is ${MAX_BYTES[kind]}.`,
        SMALLER,
      );
    }
    const stored = await storeVisualContent(ctx.core.ports.blobs, kind, text);
    visual = { title: a.title, kind, stored, height: a.height };
  }
  const { value } = await ctx.core.actor(c.threadId).step(async (s) => {
    if (s.view.activeTurn?.id !== turn.id || s.view.activeTurn.status !== "running") {
      throw new ToolError("parent_not_active", "Your turn ended before this could be shown.");
    }
    const m =
      visual !== null
        ? { visual }
        : { image: await prepareImage(ctx, s, a as ShowArgs & { imagePath: string }) };
    const bytes = "visual" in m ? m.visual.stored.size : m.image.blob.size;
    const usage = await turnUsage(ctx.core.store, turn.id);
    const over = overTurnLimit(usage, bytes);
    if (over) throw new ToolError("visual_limit", over, SMALLER);
    const item = addMediaItem(s, turn.id, m);
    return { item, bytes, left: remaining(usage, bytes) };
  });
  const kind = value.item.type === "visual" ? value.item.kind : "image";
  return { shown: true, itemId: value.item.id, kind, bytes: value.bytes, remaining: value.left };
}
