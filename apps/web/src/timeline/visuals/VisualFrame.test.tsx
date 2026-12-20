// @vitest-environment happy-dom
// What actually reaches the DOM for an agent's visual: React must render the frame with
// sandbox="allow-scripts" only (never allow-same-origin) and the CSP as the document's first word,
// and the shared Mermaid renderer must be built the same way. A wrong prop name or spread order
// here would silently hand agent HTML the app's origin.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { FRAME_SANDBOX } from "../../visuals/index.ts";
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

it("builds the shared Mermaid renderer the same way, and refuses a library it can't inline", () => {
  const f = rendererFrame("globalThis.mermaid={initialize(){},render(){}};");
  expect(f.sandbox).toBe("allow-scripts");
  expect(f.srcDoc).toMatch(CSP_FIRST);
  expect(() => rendererFrame("x</script><script>alert(1)")).toThrow();
});
