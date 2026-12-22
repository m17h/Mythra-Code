// Agent visuals in the conversation (decisions/0007, PLAN M3.21): the sandboxed frame builder, how a
// frame gets its document, the pinned renderer libraries, and the finder for fenced
// html/svg/mermaid blocks in markdown. No styling lives here; the timeline UI wraps these.
export { frameTokens } from "./base.ts";
export {
  type FencedKind,
  findFencedVisuals,
  type MarkdownSegment,
  splitFencedVisuals,
} from "./fenced.ts";
export { type FrameFonts, loadFrameFonts, MERMAID_CONFIG } from "./fonts.ts";
export {
  askForSnapshot,
  buildVisualFrame,
  FRAME_CSP,
  FRAME_SANDBOX,
  type FrameAttributes,
  type FrameLibraries,
  type FrameMessage,
  type FrameOptions,
  readFrameMessage,
  readFrameSnapshot,
  setFrameTheme,
  type VisualSource,
} from "./frame.ts";
export {
  FRAME_DOCUMENT_KEY,
  frameHostUrl,
  frameOrigin,
  loadFrameDocument,
  sendFrameDocument,
} from "./host.ts";
export { loadFrameLibraries } from "./libraries.ts";
export { LinkGate, type PageLink, readPageLink } from "./links.ts";
