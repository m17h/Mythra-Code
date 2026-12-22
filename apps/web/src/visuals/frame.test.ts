// The sandboxed visual frame (decisions/0007): it never gets `allow-same-origin`, its CSP allows no
// network and comes before anything the agent wrote, it carries the user's fonts inside it, the pinned
// libraries can be inlined, and a fenced block still streaming isn't rendered half-written.
import { afterEach, describe, expect, it, vi } from "vitest";
import { FONTS } from "../theme/fonts.ts";
import { splitFencedVisuals } from "./fenced.ts";
import { loadFrameFonts } from "./fonts.ts";
import { buildVisualFrame, FRAME_SANDBOX, readFrameMessage, type VisualSource } from "./frame.ts";
import { loadFrameLibraries } from "./libraries.ts";

const LIBS = { mermaid: "globalThis.mermaid={};", chart: "globalThis.Chart=function(){};" };
const FONT = { text: '"Literata", serif', code: '"Fira Code", monospace', faces: "" };
const OPTS = { frameId: "f1", theme: "light", fonts: FONT } as const;
const CHART = JSON.stringify({ type: "bar", labels: ["a"], series: [{ name: "s", values: [1] }] });
const KINDS: VisualSource[] = [
  { kind: "html", title: "Page", content: "<p>hi</p>" },
  { kind: "svg", title: "Pic", content: "<svg></svg>" },
  { kind: "mermaid", title: "Flow", content: "flowchart LR\n A-->B" },
  { kind: "chart", title: "Bars", content: CHART },
];

/** The policies the document declares, in order. */
function policies(doc: string): string[] {
  return [...doc.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/gi)].map((m) =>
    (m[1] ?? "").replace(/&#39;|&apos;/g, "'"),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("visual frames", () => {
  it.each(KINDS)("$kind: sandboxed without allow-same-origin, CSP blocks the network", (v) => {
    const f = buildVisualFrame(v, LIBS, OPTS);
    expect(f.sandbox).toBe(FRAME_SANDBOX);
    expect(f.sandbox.split(/\s+/)).toEqual(["allow-scripts"]);
    const csp = policies(f.doc)[0] ?? "";
    const directive = (name: string) =>
      csp
        .split(";")
        .map((d) => d.trim())
        .find((d) => d.startsWith(`${name} `));
    expect(directive("default-src")).toBe("default-src 'none'");
    for (const d of ["connect-src", "frame-src", "child-src", "worker-src", "form-action"]) {
      expect(directive(d)).toBe(`${d} 'none'`);
    }
    expect(directive("img-src")).toBe("img-src data: blob:");
    expect(directive("font-src")).toBe("font-src data:");
    expect(csp).not.toMatch(/https?:|\*|'self'|'unsafe-eval'/);
  });

  // The frame can't load the app's files, so a font it only named was the computer's own instead.
  it("carries the files of every font it names, and names none of the computer's", async () => {
    vi.stubGlobal("fetch", async () => new Response("font"));
    const fonts = await loadFrameFonts("plex-sans", "fira-code");
    const f = buildVisualFrame(KINDS[0] as VisualSource, LIBS, { ...OPTS, fonts });
    const embedded = new Set(
      [...f.doc.matchAll(/@font-face\s*\{[^}]*?"([^"]+)"[^}]*url\("data:font\/woff2;base64,/g)].map(
        (m) => m[1],
      ),
    );
    expect([...embedded].sort()).toEqual(["Cascadia Mono", "Fira Code", "IBM Plex Sans", "Inter"]);
    expect(f.doc).toContain(`body{font:14px/1.45 ${fonts.text}`);
    for (const stack of f.doc.match(/<style>[\s\S]*?<\/style>/)?.[0].match(/font[^:;{]*:[^;}]+/g) ??
      [])
      for (const [, name] of stack.matchAll(/"([^"]+)"/g)) expect(embedded).toContain(name);
  });

  it("can embed every font Settings offers", async () => {
    vi.stubGlobal("fetch", async () => new Response("font"));
    for (const [id, { label }] of Object.entries(FONTS)) {
      const { faces } = await loadFrameFonts(id as keyof typeof FONTS, "cascadia-mono");
      expect(faces).toContain(`"${label}"`);
    }
  });

  it("declares its policy before any agent content, which can only add stricter ones", () => {
    const hostile =
      '</head><meta http-equiv="Content-Security-Policy" content="default-src *">' +
      '<script>fetch("https://example.com")</script>';
    const f = buildVisualFrame({ kind: "html", title: "x", content: hostile }, LIBS, OPTS);
    const ours = f.doc.indexOf("Content-Security-Policy");
    expect(ours).toBeGreaterThan(-1);
    expect(ours).toBeLessThan(f.doc.indexOf(hostile));
    expect(policies(f.doc)[0]).toMatch(/^default-src 'none'/);
  });

  it("keeps agent text inside the script it's passed to", () => {
    const evil = "A-->B</script><script>alert(1)</script><!--";
    const f = buildVisualFrame({ kind: "mermaid", title: "t", content: evil }, LIBS, OPTS);
    expect(f.doc).not.toContain("</script><script>alert(1)");
    expect(f.doc).toContain("\\u003c/script>");
  });

  it("can inline the pinned Mermaid and Chart.js builds", async () => {
    const mermaid = await loadFrameLibraries("mermaid");
    const chart = await loadFrameLibraries("chart");
    expect(mermaid.mermaid?.length).toBeGreaterThan(100_000);
    expect(() =>
      buildVisualFrame(KINDS[2] as VisualSource, { ...mermaid, ...chart }, OPTS),
    ).not.toThrow();
    expect(() =>
      buildVisualFrame(KINDS[3] as VisualSource, { ...mermaid, ...chart }, OPTS),
    ).not.toThrow();
  });

  it("accepts messages only from its own frame window", () => {
    const win = {};
    const data = { mythraFrame: "f1", type: "size", height: 120 };
    expect(readFrameMessage({ source: win, origin: "null", data }, win, "f1")).toEqual({
      type: "size",
      height: 120,
    });
    expect(readFrameMessage({ source: {}, origin: "null", data }, win, "f1")).toBeNull();
    expect(readFrameMessage({ source: win, origin: "https://x", data }, win, "f1")).toBeNull();
    expect(readFrameMessage({ source: win, origin: "null", data }, win, "f2")).toBeNull();
  });
});

describe("fenced visuals", () => {
  it("renders closed html/svg/mermaid fences and leaves one still streaming as markdown", () => {
    const md = [
      "Before",
      "```mermaid",
      "flowchart LR",
      "```",
      "````md",
      "```html",
      "<p>quoted, not rendered</p>",
      "```",
      "````",
      "~~~svg",
      "<svg/>",
    ].join("\n");
    expect(splitFencedVisuals(md)).toEqual([
      { type: "markdown", text: "Before" },
      { type: "visual", kind: "mermaid", content: "flowchart LR" },
      {
        type: "markdown",
        text: "````md\n```html\n<p>quoted, not rendered</p>\n```\n````\n~~~svg\n<svg/>",
      },
    ]);
  });
});
