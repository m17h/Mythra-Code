// Text for the perf harness: replies, diffs, tables and visuals of realistic shape and length, the
// same on every run (a seeded generator), so two runs measure the same work.
import type { VisualKind } from "@mythra/protocol";

export type Rng = () => number;

/** mulberry32: small, fast and good enough to vary the text. */
export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const pick = <T>(r: Rng, list: readonly T[]): T => list[Math.floor(r() * list.length)] as T;
const between = (r: Rng, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

const AREAS = [
  "router",
  "session store",
  "invoice totals",
  "upload queue",
  "theme",
  "search index",
];
const FILES = [
  "src/router.ts",
  "src/session/store.ts",
  "src/billing/invoice.ts",
  "src/upload/queue.ts",
  "src/theme.ts",
  "src/search/index.ts",
  "src/components/Header.tsx",
];
const SENTENCES: ((r: Rng) => string)[] = [
  (r) =>
    `The ${pick(r, AREAS)} already handles this, but only when the first request has finished.`,
  (r) => `I moved the check into \`${pick(r, FILES)}\` so every caller gets it.`,
  () => "That keeps the public API as it is, and the old behaviour stays the default.",
  (r) => `Reading \`${pick(r, FILES)}\` shows the value is computed **twice** per render.`,
  () => "The tests pass, and the slow case went from 420 ms to 35 ms on the sample data.",
  (r) => `One thing to decide: should the ${pick(r, AREAS)} retry, or tell the user and stop?`,
  () => "Nothing else reads that field, so removing it is safe.",
  (r) => `See [the notes](https://example.com/notes/${between(r, 100, 999)}) for the background.`,
  () => "I left the migration out on purpose; it needs its own change.",
  (r) =>
    `The failure only shows with more than ${between(r, 20, 900)} rows, which is why CI missed it.`,
];

export function paragraph(r: Rng, sentences: number): string {
  return Array.from({ length: sentences }, () => pick(r, SENTENCES)(r)).join(" ");
}

const CODE = [
  "export async function load(id: string, signal: AbortSignal): Promise<Row[]> {",
  "  const cached = cache.get(id);",
  "  if (cached && cached.at > Date.now() - TTL_MS) return cached.rows;",
  '  const res = await fetch("/api/rows/" + encodeURIComponent(id), { signal });',
  '  if (!res.ok) throw new Error("rows: HTTP " + res.status);',
  "  const rows = parseRows(await res.json());",
  "  cache.set(id, { at: Date.now(), rows });",
  "  return rows;",
  "}",
  "",
  "/** Newest first; rows without a date sort last. */",
  "export function byDate(a: Row, b: Row): number {",
  "  return (b.date ?? 0) - (a.date ?? 0);",
  "}",
];

function code(r: Rng): string {
  const lines = Array.from({ length: between(r, 8, 28) }, (_, i) => CODE[i % CODE.length]);
  return ["```ts", ...lines, "```"].join("\n");
}

export function diff(r: Rng): string {
  const file = pick(r, FILES);
  const at = between(r, 10, 400);
  const lines = Array.from({ length: between(r, 12, 36) }, (_, i) => {
    const line = CODE[i % CODE.length] ?? "";
    return i % 5 === 1 ? `-${line}` : i % 5 === 2 || i % 7 === 3 ? `+${line}` : ` ${line}`;
  });
  return ["```diff", `--- a/${file}`, `+++ b/${file}`, `@@ -${at},24 +${at},26 @@`]
    .concat(lines, "```")
    .join("\n");
}

function table(r: Rng): string {
  const rows = Array.from(
    { length: between(r, 3, 8) },
    () => `| \`${pick(r, FILES)}\` | ${between(r, 1, 400)} | ${between(r, 1, 90)} ms |`,
  );
  return ["| File | Lines | Time |", "|---|---:|---:|", ...rows].join("\n");
}

function list(r: Rng): string {
  return Array.from({ length: between(r, 2, 6) }, () => `- ${paragraph(r, 1)}`).join("\n");
}

/** One reply: most are a few sentences, some carry a list, code, a diff or a table. */
export function reply(r: Rng, n: number): string {
  const head = paragraph(r, between(r, 1, 4));
  switch (n % 8) {
    case 1:
      return `${head}\n\n${list(r)}`;
    case 3:
      return `${head}\n\n${diff(r)}\n\n${paragraph(r, 1)}`;
    case 5:
      return `### What changed\n\n${head}\n\n${code(r)}\n\n${paragraph(r, 2)}`;
    case 7:
      return `${head}\n\n${table(r)}`;
    default:
      return head;
  }
}

/** Each kind of visual an agent shows, small enough to ride in its item. */
export function visual(r: Rng, n: number): { kind: VisualKind; title: string; content: string } {
  const values = () => Array.from({ length: 6 }, () => between(r, 20, 240));
  switch (n % 4) {
    case 0:
      return {
        kind: "chart",
        title: "Bundle size by route",
        content: JSON.stringify({
          type: n % 8 === 0 ? "bar" : "line",
          labels: ["/", "/settings", "/billing", "/reports", "/search", "/login"],
          series: [
            { name: "Before", values: values() },
            { name: "After", values: values() },
          ],
          unit: " kB",
        }),
      };
    case 1:
      return {
        kind: "mermaid",
        title: "Request flow",
        content:
          "flowchart LR\n  UI[Page] --> Q[Queue]\n  Q --> W[Worker]\n  W --> DB[(Store)]\n  W --> UI",
      };
    case 2:
      return {
        kind: "svg",
        title: "Layout sketch",
        content: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 180"><rect width="400" height="180" rx="8" fill="#8883"/>${values()
          .map(
            (v, i) => `<rect x="${20 + i * 62}" y="${170 - v / 2}" width="44" height="${v / 2}"/>`,
          )
          .join("")}</svg>`,
      };
    default:
      return {
        kind: "html",
        title: "Test summary",
        content: `<!doctype html><title>Test summary</title><style>body{font:14px system-ui;margin:16px}td{padding:4px 12px}</style><table>${values()
          .map((v, i) => `<tr><td>suite ${i + 1}</td><td>${v} passed</td></tr>`)
          .join("")}</table>`,
      };
  }
}

export const toolPath = (r: Rng) => pick(r, FILES);
