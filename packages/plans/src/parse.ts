// The plan parser (M5.1): a Markdown file's headings and checkbox items, each with where it is, so a
// tick can change one character of the file and nothing else. It reads what plans are written in
// (`#` headings, GFM task items, nesting, wrapped lines) and skips what only looks like an item:
// code blocks, HTML comments, front matter, quotes. Pure: no I/O and no clock.
import { digestOf, hash, oneLine } from "./hash.ts";
import { assignKeys } from "./identity.ts";
import { readLabel } from "./label.ts";
import type { Plan, PlanItem, PlanSection } from "./types.ts";

interface Line {
  text: string;
  start: number;
}

/** An item while its lines are still being read. */
interface Draft {
  item: Omit<PlanItem, "key" | "digest" | "body" | "text" | "id" | "parallel" | "tags">;
  own: string[];
  /** Index of the last line of its first paragraph, and the column its content starts at. */
  ownEnd: number;
  content: number;
}

/** A list entry still open: lines indented to `content` belong to it. */
interface Open {
  content: number;
  draft: Draft | null;
}

const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})/;
const HEADING = /^(#{1,6})(?:[ \t]+(.*))?$/;
const RULE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const ENTRY = /^([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const BOX = /^\[([ xX])\](?=[ \t])/;

function splitLines(source: string): Line[] {
  const lines: Line[] = [];
  // A byte order mark isn't part of the first line.
  let start = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (const m of source.matchAll(/\r\n|\n|\r/g)) {
    lines.push({ text: source.slice(start, m.index), start });
    start = m.index + m[0].length;
  }
  if (start < source.length) lines.push({ text: source.slice(start), start });
  return lines;
}

/** Width of leading white space, with tabs to the next multiple of 4 as Markdown counts them. */
function columns(space: string, from = 0): number {
  let n = from;
  for (const c of space) n = c === "\t" ? n + 4 - (n % 4) : n + 1;
  return n - from;
}

/** Index of the first line after YAML front matter; 0 when there is none. */
function afterFrontMatter(lines: readonly Line[]): number {
  if (lines[0]?.text.trimEnd() !== "---") return 0;
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l.text));
  return end === -1 ? 0 : end + 1;
}

export function parsePlan(source: string): Plan {
  const lines = splitLines(source);
  const sections: PlanSection[] = [];
  const drafts: Draft[] = [];
  const intros: string[][] = [];
  let open: Open[] = [];
  let fence: string | null = null;
  let comment = false;
  /** Lines of the paragraph being read; null between blocks. */
  let paragraph: string[] | null = null;

  /** This line belongs to every item still open. */
  const touch = (i: number) => {
    for (const o of open) if (o.draft) o.draft.item.endLine = i + 1;
  };

  for (let i = afterFrontMatter(lines); i < lines.length; i++) {
    const { text, start } = lines[i] as Line;
    const rest = text.trimStart();
    if (fence) {
      touch(i);
      if (rest.startsWith(fence) && /^(`+|~+)\s*$/.test(rest)) fence = null;
      continue;
    }
    if (comment) {
      comment = !text.includes("-->");
      continue;
    }
    if (rest === "") {
      paragraph = null;
      continue;
    }
    const lead = text.slice(0, text.length - rest.length);
    const col = columns(lead);
    const inner = open.filter((o) => col >= o.content);
    // Four columns past what it sits in is code, not a block (unless it wraps a paragraph).
    const block = col - (inner.at(-1)?.content ?? 0) < 4;
    const fenced = block ? FENCE.exec(rest) : null;
    const heading = block && inner.length === 0 ? HEADING.exec(rest) : null;
    const rule = block && RULE.test(rest);
    let entry = block && !rule ? ENTRY.exec(rest) : null;
    // "2024. A year" in a wrapped sentence isn't a list; only a list's first number can cut in.
    if (entry && paragraph && open.length === 0 && /^\d/.test(rest) && !/^1[.)]/.test(rest)) {
      entry = null;
    }
    const starts = fenced || heading || rule || entry || rest.startsWith("<!--") || rest[0] === ">";
    if (paragraph && !starts) {
      paragraph.push(rest);
      touch(i);
      for (const o of open) if (o.draft?.own === paragraph) o.draft.ownEnd = i;
      continue;
    }
    open = inner;
    paragraph = null;

    if (heading) {
      const title = (heading[2] ?? "").replace(/(^|[ \t]+)#+[ \t]*$/, "").trim();
      const level = (heading[1] as string).length;
      sections.push({ title, level, line: i + 1, path: [], intro: "" });
      intros.push([]);
      continue;
    }
    touch(i);
    if (rest.startsWith("<!--")) {
      comment = !rest.includes("-->");
      continue;
    }
    if (fenced) {
      fence = fenced[1] as string;
      continue;
    }
    if (rule || !block || rest[0] === ">") continue;
    if (!entry) {
      // The first paragraph under a heading, before its items, introduces the section.
      const intro = intros.at(-1);
      const itemsYet = drafts.at(-1)?.item.section === sections.length - 1;
      paragraph = intro?.length === 0 && open.length === 0 && !itemsYet ? intro : [];
      paragraph.push(rest);
      continue;
    }

    const marker = entry[1] as string;
    const space = entry[2] as string;
    const gap = columns(space, col + marker.length);
    const content = col + marker.length + (gap >= 1 && gap <= 4 ? gap : 1);
    const said = entry[3] as string;
    const box = BOX.exec(said);
    if (!box || said.slice(3).trim() === "") {
      open.push({ content, draft: null });
      paragraph = [said];
      continue;
    }
    const parent = open.findLast((o) => o.draft)?.draft;
    const own = [said.slice(3).trim()];
    const draft: Draft = {
      item: {
        checked: box[1] !== " ",
        section: sections.length === 0 ? null : sections.length - 1,
        parent: parent ? drafts.indexOf(parent) : null,
        line: i + 1,
        endLine: i + 1,
        mark: start + lead.length + marker.length + space.length + 1,
      },
      own,
      ownEnd: i,
      content,
    };
    drafts.push(draft);
    open.push({ content, draft });
    paragraph = own;
  }

  const title = sections.find((s) => s.level === 1)?.title ?? null;
  sections.forEach((s, i) => {
    s.intro = oneLine((intros[i] ?? []).join(" "));
    s.path = pathOf(sections, i);
  });
  const items = drafts.map((d): Omit<PlanItem, "key"> => {
    const body = lines.slice(d.ownEnd + 1, d.item.endLine).map((l) => outdent(l.text, d.content));
    const raw = lines.slice(d.item.line - 1, d.item.endLine).map((l) => l.text);
    return {
      ...d.item,
      ...readLabel(oneLine(d.own.join(" "))),
      body: body
        .join("\n")
        .replace(/^\s*\n/, "")
        .trimEnd(),
      digest: digestOf(raw),
    };
  });
  return { revision: hash(source, 32), title, sections, items: assignKeys(items) };
}

/** `sections[i]`'s headings, outermost first, without the document's own title. */
function pathOf(sections: readonly PlanSection[], i: number): string[] {
  const self = sections[i] as PlanSection;
  const path = [self.title];
  let level = self.level;
  for (let j = i - 1; j >= 0; j--) {
    const s = sections[j] as PlanSection;
    if (s.level >= level) continue;
    level = s.level;
    if (s.level > 1) path.unshift(s.title);
  }
  return path;
}

/** `text` without up to `width` columns of indentation. */
function outdent(text: string, width: number): string {
  let i = 0;
  while (
    i < text.length &&
    /[ \t]/.test(text[i] as string) &&
    columns(text.slice(0, i + 1)) <= width
  )
    i++;
  return text.slice(i);
}
