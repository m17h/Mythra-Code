// `mythra_show` (decisions/0007, PLAN M3.21): the agent shows Morgan a chart, a diagram, an HTML page
// or a picture. It becomes a visual or image item of the caller's running turn. Content is checked
// and stored before the step; the step checks the turn is still the caller's and the per-turn
// budget, then adds the item with its blob reference. An image path is read only when its real
// path is inside the thread's checkout or the engine's attachment store.
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { VISUAL_LIMITS, type VisualKind, type VisualUpdate } from "@mythra/protocol";
import type { ShowArgs, ShowResult } from "@mythra/protocol/mcp";
import {
  type AgentCaller,
  type DelegationCtx,
  requireRun,
  ToolError,
} from "../delegation/context.ts";
import { type ThreadStep, workDir } from "../engine/view.ts";
import { locateFiles } from "../files/locate.ts";
import {
  addMediaItem,
  type NewImage,
  type NewVisual,
  nextVersion,
  overTurnLimit,
  remaining,
  storeImage,
  storeVisualContent,
  turnUsage,
} from "./media.ts";
import { outsideLoads } from "./outside.ts";
import { embedImages } from "./page-images.ts";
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

/** What the tool answers, and the picture that goes beside it when the agent asked for one. */
export interface Shown {
  result: ShowResult;
  pngBase64?: string;
}

export async function show(ctx: DelegationCtx, c: AgentCaller, a: ShowArgs): Promise<Shown> {
  const turn = await requireRun(ctx, c);
  let visual: NewVisual | null = null;
  const notes: string[] = [];
  if (a.imagePath === undefined) {
    const { kind, text: written } = visualText(a);
    let text = written;
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_BYTES[kind]) {
      throw new ToolError(
        "visual_limit",
        `This ${kind} is ${bytes} bytes; the limit is ${MAX_BYTES[kind]}.`,
        SMALLER,
      );
    }
    if (kind === "html" || kind === "svg") {
      const { needs, misses } = outsideLoads(text);
      if (needs.length) {
        throw new ToolError(
          "refused",
          `Not shown: visuals have no network, and this page needs ${needs.join(", ")}.`,
          needs.some((url) => /chart(?:\.umd)?(?:\.min)?\.js/i.test(url))
            ? 'Chart.js is built in: load it with <script src="mythra:chart.js"></script> instead.'
            : "Put the CSS and JS inside the page, or use chart or mermaid, then show it again.",
        );
      }
      if (misses.length) {
        notes.push(
          `These won't load (visuals have no network): ${misses.join(", ")}. Save them in your working folder and use their path, or inline SVG.`,
        );
      }
      const { store, ports } = ctx.core;
      const page = await embedImages(text, (paths) =>
        locateFiles(store, ports.git, c.threadId, paths),
      );
      text = page.html;
      notes.push(...page.notes);
    }
    const stored = await storeVisualContent(ctx.core.ports.blobs, kind, text);
    visual = { title: a.title, kind, stored, height: a.height };
  }
  const { value } = await ctx.core.actor(c.threadId).step(async (s) => {
    if (s.view.activeTurn?.id !== turn.id || s.view.activeTurn.status !== "running") {
      throw new ToolError("parent_not_active", "Your turn ended before this could be shown.");
    }
    let update: VisualUpdate | null = null;
    if (a.replaces !== undefined) {
      update = await nextVersion(ctx.core.store, c.threadId, a.replaces);
      if (!update) {
        throw new ToolError(
          "not_found",
          `No page ${a.replaces} in this thread to replace.`,
          "Use the itemId mythra_show returned, or leave out replaces to show a new page.",
        );
      }
    }
    const m =
      visual !== null
        ? { visual: { ...visual, update: update ?? undefined } }
        : { image: await prepareImage(ctx, s, a as ShowArgs & { imagePath: string }) };
    const bytes = "visual" in m ? m.visual.stored.size : m.image.blob.size;
    const usage = await turnUsage(ctx.core.store, turn.id);
    const over = overTurnLimit(usage, bytes);
    if (over) throw new ToolError("visual_limit", over, SMALLER);
    const item = addMediaItem(s, turn.id, m);
    return { item, version: update?.version, bytes, left: remaining(usage, bytes) };
  });
  const kind = value.item.type === "visual" ? value.item.kind : "image";
  const result: ShowResult = {
    shown: true,
    itemId: value.item.id,
    kind,
    bytes: value.bytes,
    ...(value.version === undefined ? {} : { version: value.version }),
    remaining: value.left,
    ...(notes.length ? { notes } : {}),
  };
  if (!a.check || !visual) return { result };
  const { content, blob } = visual.stored;
  const seen = await ctx.core.checks.ask({
    threadId: c.threadId,
    kind: visual.kind,
    title: visual.title,
    ...(content === undefined ? {} : { content }),
    ...(blob ? { blob } : {}),
    mode: a.check === "current" ? undefined : a.check,
  });
  if ("failed" in seen) return { result: { ...result, check: seen } };
  return { result: { ...result, check: seen.facts }, pngBase64: seen.pngBase64 };
}
