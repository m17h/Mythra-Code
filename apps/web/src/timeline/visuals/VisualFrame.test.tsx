// @vitest-environment happy-dom
// What actually reaches the DOM for an agent's visual: React must render the frame with
// sandbox="allow-scripts" only (never allow-same-origin) and the CSP as the document's first word,
// in a browser as srcdoc and in the desktop app from the shell's frame origin, and the shared
// Mermaid renderer must be built the same way. A wrong prop name or spread order here would
// silently hand agent HTML the app's origin.
import { SHELL_FRAME_ORIGIN_GLOBAL } from "@mythra/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FRAME_SANDBOX, frameTokens, loadFrameFonts } from "../../visuals/index.ts";
import { Disclosure, TimelineContext, type TimelineEnv, Viewer } from "../context.ts";
import { rendererFrame } from "./mermaid.ts";
import { VisualFrame } from "./VisualFrame.tsx";

/** The policy is the first thing in the document, before anything the agent wrote. */
const CSP_FIRST =
  /^<!doctype html><html><head><meta charset="utf-8">\s*<meta http-equiv="Content-Security-Policy" content="default-src (&#39;|')none/;

const ENV: TimelineEnv = {
  threadId: "t",
  checkoutId: null,
  openUrl() {},
  openLink() {},
  disclosure: new Disclosure(),
  viewer: new Viewer(),
};

// The fonts are read once and kept, so a frame builds without a server here.
beforeEach(async () => {
  vi.stubGlobal("fetch", async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }));
  await loadFrameFonts("figtree", "cascadia-mono");
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("renders agent HTML in a frame sandboxed to scripts only, CSP first", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const hostile = '<script>top.location="https://example.com"</script><p>hi</p>';
  await act(async () => {
    root.render(
      <TimelineContext value={ENV}>
        <VisualFrame frameKey="k" kind="html" title="Page" content={hostile} />
      </TimelineContext>,
    );
  });
  const frame = host.querySelector("iframe");
  expect(frame).not.toBeNull();
  expect(frame?.getAttribute("sandbox")).toBe(FRAME_SANDBOX);
  expect(frame?.getAttribute("sandbox")?.split(/\s+/)).toEqual(["allow-scripts"]);
  expect(frame?.getAttribute("srcdoc")).toMatch(CSP_FIRST);
  expect(frame?.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(frame?.hasAttribute("src")).toBe(false);
  await act(async () => root.unmount());
});

it("in the desktop app, loads the shell's frame origin and posts the document, never srcdoc", async () => {
  // A srcdoc frame there would inherit the app's CSP, which runs no inline script (PLATFORM-032).
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(SHELL_FRAME_ORIGIN_GLOBAL, "http://mythra-frame.localhost");
  // Not in the document: happy-dom would try to load the src (and log that it can't).
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <TimelineContext value={ENV}>
        <VisualFrame frameKey="k" kind="html" title="Page" content="<p>hi</p>" />
      </TimelineContext>,
    );
  });
  const frame = host.querySelector("iframe");
  if (!frame) throw new Error("no frame");
  expect(frame.getAttribute("sandbox")?.split(/\s+/)).toEqual(["allow-scripts"]);
  expect(frame.getAttribute("src")).toBe("http://mythra-frame.localhost/");
  expect(frame.hasAttribute("srcdoc")).toBe(false);
  const postMessage = vi.fn();
  Object.defineProperty(frame, "contentWindow", { value: { postMessage } });
  // The frame is also told the app's mode; only the documents are counted.
  const documents = () => postMessage.mock.calls.filter(([m]) => "mythraFrameDocument" in m).length;
  frame.dispatchEvent(new Event("load"));
  expect(documents()).toBe(1);
  expect(postMessage).toHaveBeenCalledWith(
    { mythraFrameDocument: expect.stringMatching(CSP_FIRST) },
    "*",
  );
  // The host page writing the document fires load again: that's the visual, which must not be sent
  // its own source. A load after that is the host page reloading, and gets the document again.
  frame.dispatchEvent(new Event("load"));
  expect(documents()).toBe(1);
  frame.dispatchEvent(new Event("load"));
  expect(documents()).toBe(2);
  await act(async () => root.unmount());
});

it("builds the shared Mermaid renderer the same way, and refuses a library it can't inline", () => {
  const fonts = { text: '"Inter", sans-serif', code: '"Fira Code", monospace', faces: "" };
  const f = rendererFrame("globalThis.mermaid={initialize(){},render(){}};", fonts);
  expect(f.sandbox).toBe("allow-scripts");
  expect(f.doc).toMatch(CSP_FIRST);
  expect(() => rendererFrame("x</script><script>alert(1)", fonts)).toThrow();
});

// A built stylesheet has no light-dark() left, so a token read from the page is one mode's: a chart
// drawn in dark stayed dark in light.
it("gives a frame both modes' colours, whichever mode the app is in", () => {
  const style = document.createElement("style");
  style.textContent = `:root,[data-scope=light]{--bg-content:white;--r-md:8px}
[data-mode=dark],[data-scope=dark]{--bg-content:black}`;
  document.head.append(style);
  document.documentElement.dataset.mode = "dark";
  expect(frameTokens().split(";")).toEqual(["--bg-content:light-dark(white,black)", "--r-md:8px"]);
  expect(document.querySelector("[data-scope]")).toBeNull();
  style.remove();
});
