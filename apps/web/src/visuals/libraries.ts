// The pinned Mermaid and Chart.js builds a visual frame inlines (frame.ts). They're bundled with the
// app as text and loaded on first use, so the main bundle doesn't carry them and no frame ever
// fetches a library. Imported by relative path because chart.js's exports map leaves out its UMD
// build; the versions are pinned exactly in package.json.
import type { VisualKind } from "@mythra/protocol";
import type { FrameLibraries } from "./frame.ts";
import { wantsChart } from "./page-chart.ts";

let mermaid: Promise<string> | null = null;
let chart: Promise<string> | null = null;

/** The libraries a visual needs: none for svg, and none for a page unless it asks (page-chart.ts). */
export async function loadFrameLibraries(kind: VisualKind, content = ""): Promise<FrameLibraries> {
  if (kind === "mermaid") {
    mermaid ??= import("../../node_modules/mermaid/dist/mermaid.min.js?raw").then(
      (m) => m.default,
      (err) => {
        mermaid = null; // a failed load (an offline chunk fetch) can be tried again
        throw err;
      },
    );
    return { mermaid: await mermaid };
  }
  if (kind === "chart" || (kind === "html" && wantsChart(content))) {
    chart ??= import("../../node_modules/chart.js/dist/chart.umd.min.js?raw").then(
      (m) => m.default,
      (err) => {
        chart = null;
        throw err;
      },
    );
    return { chart: await chart };
  }
  return {};
}
