// Block-level markdown for agent replies: paragraphs, headings, fenced code, lists, quotes, rules and
// GFM pipe tables. It never produces HTML; Markdown.tsx renders the blocks as React elements, so
// nothing an agent writes reaches the DOM as markup (its html/svg/mermaid fences go to the sandboxed
// frame instead). Each block keeps its source, so a streaming reply re-renders only its last block.

export type Align = "left" | "center" | "right" | null;

export type Block = { src: string } & (
  | { type: "paragraph"; text: string }
  | { type: "heading"; level: number; text: string }
  | { type: "code"; lang: string; text: string; closed: boolean }
  | { type: "quote"; blocks: Block[] }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "hr" }
  | { type: "table"; align: Align[]; head: string[]; rows: string[][] }
);

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+(.*))?$/;
const DELIM = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/;
const BLANK = /^\s*$/;

function fenceOpen(line: string) {
  const m = FENCE.exec(line);
  if (!m?.[2]) return null;
  const marker = m[2];
  const info = (m[3] ?? "").trim();
  // A backtick fence's info string can't contain a backtick (that is inline code).
  if (marker[0] === "`" && info.includes("`")) return null;
  return { indent: m[1]?.length ?? 0, char: marker[0] as string, length: marker.length, info };
}

const isTableStart = (lines: readonly string[], i: number) =>
  (lines[i] ?? "").includes("|") &&
  DELIM.test(lines[i + 1] ?? "") &&
  (lines[i + 1] ?? "").includes("-");

/** Whether a line begins a block other than a paragraph (it ends a paragraph). */
function startsBlock(lines: readonly string[], i: number): boolean {
  const line = lines[i] ?? "";
  return (
    !!fenceOpen(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    QUOTE.test(line) ||
    ITEM.test(line) ||
    isTableStart(lines, i)
  );
}

function cells(row: string): string[] {
  let r = row.trim();
  if (r.startsWith("|")) r = r.slice(1);
  if (r.endsWith("|") && !r.endsWith("\\|")) r = r.slice(0, -1);
  return r.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

const alignOf = (c: string): Align =>
  c.startsWith(":") && c.endsWith(":")
    ? "center"
    : c.endsWith(":")
      ? "right"
      : c.startsWith(":")
        ? "left"
        : null;

export function parseBlocks(text: string): Block[] {
  return parseLines(text.replace(/\r\n?/g, "\n").split("\n"));
}

function parseLines(lines: readonly string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  const src = (from: number, to: number) => lines.slice(from, to).join("\n");
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const start = i;
    if (BLANK.test(line)) {
      i++;
      continue;
    }
    const fence = fenceOpen(line);
    if (fence) {
      const body: string[] = [];
      let closed = false;
      for (i++; i < lines.length; i++) {
        const l = lines[i] ?? "";
        const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(l);
        if (m?.[1] && m[1][0] === fence.char && m[1].length >= fence.length) {
          closed = true;
          i++;
          break;
        }
        body.push(l.replace(new RegExp(`^ {0,${fence.indent}}`), ""));
      }
      const lang = fence.info.split(/\s+/)[0] ?? "";
      out.push({ type: "code", lang, text: body.join("\n"), closed, src: src(start, i) });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading?.[1]) {
      i++;
      out.push({
        type: "heading",
        level: heading[1].length,
        text: heading[2] ?? "",
        src: line,
      });
      continue;
    }
    if (HR.test(line)) {
      i++;
      out.push({ type: "hr", src: line });
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && !BLANK.test(lines[i] ?? "")) {
        const m = QUOTE.exec(lines[i] ?? "");
        if (!m && startsBlock(lines, i)) break;
        inner.push(m ? (m[1] ?? "") : (lines[i] ?? ""));
        i++;
      }
      out.push({ type: "quote", blocks: parseLines(inner), src: src(start, i) });
      continue;
    }
    if (ITEM.test(line)) {
      i = parseList(lines, i, out);
      continue;
    }
    if (isTableStart(lines, i)) {
      const head = cells(line);
      const align = cells(lines[i + 1] ?? "").map(alignOf);
      const rows: string[][] = [];
      for (
        i += 2;
        i < lines.length && (lines[i] ?? "").includes("|") && !BLANK.test(lines[i] ?? "");
        i++
      ) {
        rows.push(cells(lines[i] ?? ""));
      }
      out.push({ type: "table", align, head, rows, src: src(start, i) });
      continue;
    }
    const para: string[] = [line];
    for (i++; i < lines.length && !BLANK.test(lines[i] ?? "") && !startsBlock(lines, i); i++) {
      para.push(lines[i] ?? "");
    }
    out.push({
      type: "paragraph",
      text: para.map((l) => l.trimStart()).join("\n"),
      src: src(start, i),
    });
  }
  return out;
}

/** A list from line `i`; pushes it and returns the index after it. */
function parseList(lines: readonly string[], from: number, out: Block[]): number {
  const first = ITEM.exec(lines[from] ?? "");
  const marker = first?.[2] ?? "-";
  const ordered = /\d/.test(marker);
  const kind = (m: string) => (/\d/.test(m) ? `n${m.at(-1)}` : m);
  const items: string[][] = [];
  let i = from;
  let content = 2;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const m = ITEM.exec(line);
    if (m?.[2] && (m[1]?.length ?? 0) < content && kind(m[2]) === kind(marker)) {
      content =
        (m[1]?.length ?? 0) +
        m[2].length +
        Math.min(4, Math.max(1, (m[3] ?? " ").length - (m[4] ?? "").length));
      items.push([m[4] ?? ""]);
      i++;
      continue;
    }
    const current = items.at(-1);
    if (!current) break;
    if (BLANK.test(line)) {
      // A blank line continues the item only if indented content follows.
      const next = lines[i + 1] ?? "";
      if (!BLANK.test(next) && (/^\s*/.exec(next)?.[0].length ?? 0) >= content) {
        current.push("");
        i++;
        continue;
      }
      break;
    }
    const indent = /^\s*/.exec(line)?.[0].length ?? 0;
    if (indent >= content) current.push(line.slice(content));
    else if (!startsBlock(lines, i))
      current.push(line.trimStart()); // lazy continuation
    else break;
    i++;
  }
  out.push({
    type: "list",
    ordered,
    start: ordered ? Number.parseInt(marker, 10) : 1,
    items: items.map((lines) => parseLines(lines)),
    src: lines.slice(from, i).join("\n"),
  });
  return i;
}
