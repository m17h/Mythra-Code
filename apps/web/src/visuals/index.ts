// Agent visuals in the conversation (decisions/0007, PLAN M3.21): the sandboxed frame builder, the
// pinned renderer libraries, and the finder for fenced html/svg/mermaid blocks in markdown. No
// styling lives here; the timeline UI wraps these.
export { chartConfig, DEFAULT_PALETTE } from "./chart.ts";
export {
  type FencedKind,
  findFencedVisuals,
  type MarkdownSegment,
  splitFencedVisuals,
} from "./fenced.ts";
export {
  buildVisualFrame,
  FRAME_CSP,
  FRAME_SANDBOX,
  type FrameAttributes,
  type FrameLibraries,
  type FrameMessage,
  type FrameOptions,
  readFrameMessage,
  type VisualSource,
} from "./frame.ts";
export { loadFrameLibraries } from "./libraries.ts";
