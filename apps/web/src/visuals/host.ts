// How a visual frame gets its document (protocol.md §5.5a). A `srcdoc` frame inherits the page's own
// CSP, and the desktop app's allows no inline script, so no visual would run there. In the app the
// frame instead loads the shell's host page from an origin of its own (`SHELL_FRAME_ORIGIN_GLOBAL`),
// whose response carries the frame's CSP. The host page takes the document from its parent by
// postMessage and writes it into itself. In a plain browser (`pnpm dev:ui`), where the page has no
// CSP, the document goes in as `srcdoc`, and its meta tag is the frame's policy. Either way the frame
// keeps `sandbox="allow-scripts"`, so its origin is opaque.
// quirk: PLATFORM-032
import { SHELL_FRAME_ORIGIN_GLOBAL } from "@mythra/protocol";

/** The field the host page reads its document from (apps/desktop/src-tauri/src/frame_host.rs). */
export const FRAME_DOCUMENT_KEY = "mythraFrameDocument";

/** The shell's frame origin, or null where there is none (a browser): frames use srcdoc then. */
export function frameOrigin(): string | null {
  const origin = (globalThis as Record<string, unknown>)[SHELL_FRAME_ORIGIN_GLOBAL];
  return typeof origin === "string" && /^[a-z][a-z\d+.-]*:\/\/[^/?#]+$/i.test(origin)
    ? origin
    : null;
}

export const frameHostUrl = (origin: string) => `${origin}/`;

// Frames whose host page has been sent its document and hasn't fired the load that writing it causes.
const sent = new WeakSet<HTMLIFrameElement>();

/**
 * The frame's load handler: hands the host page its document. Writing it (document.open … close)
 * fires load once more; that load is the visual itself, so it gets nothing, and the visual never
 * receives its own source as a message. A later load is the host page again (a reload) and gets the
 * document again. False when it was the visual's own load.
 */
export function sendFrameDocument(frame: HTMLIFrameElement, doc: string): boolean {
  if (sent.delete(frame)) return false;
  sent.add(frame);
  // "*": a sandboxed frame's origin is opaque, so no target origin can name it. The message holds
  // only what the agent wrote.
  frame.contentWindow?.postMessage({ [FRAME_DOCUMENT_KEY]: doc }, "*");
  return true;
}

/** Gives a frame made outside React (the shared Mermaid renderer) its document, as Frame.tsx does. */
export function loadFrameDocument(frame: HTMLIFrameElement, doc: string): void {
  const origin = frameOrigin();
  if (!origin) {
    frame.srcdoc = doc;
    return;
  }
  frame.addEventListener("load", () => sendFrameDocument(frame, doc));
  frame.src = frameHostUrl(origin);
}
