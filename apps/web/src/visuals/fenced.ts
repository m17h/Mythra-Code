// Fenced `html`, `svg` and `mermaid` blocks in an agent's markdown reply (decisions/0007). They
// render through the same sandboxed frame as `mythra_show` visuals; everything else stays markdown.
// Fences follow CommonMark at the top level: up to three spaces of indent, three or more backticks
// or tildes, and a closing fence of the same character at least as long. A block that hasn't
// closed yet (the reply is still streaming) stays markdown until it does.

export type FencedKind = "html" | "svg" | "mermaid";

export type MarkdownSegment =
  { type: "markdown"; text: string } | { type: "visual"; kind: FencedKind; content: string };

const KINDS: ReadonlySet<string> = new Set(["html", "svg", "mermaid"]);
const OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;

interface Fence {
  indent: number;
  char: string;
  length: number;
  info: string;
  start: number;
  body: string[];
}

function closes(line: string, f: Fence): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return !!m?.[1] && m[1][0] === f.char && m[1].length >= f.length;
}

/** Strips up to the opening fence's indent from a content line, as CommonMark does. */
const dedent = (line: string, n: number) => line.replace(new RegExp(`^ {0,${n}}`), "");

/** Splits markdown into plain runs and renderable fenced visuals, in order. */
export function splitFencedVisuals(markdown: string): MarkdownSegment[] {
  const lines = markdown.split("\n");
  const out: MarkdownSegment[] = [];
  let plain: string[] = [];
  let fence: Fence | null = null;
  const flush = () => {
    if (plain.length) out.push({ type: "markdown", text: plain.join("\n") });
    plain = [];
  };
  lines.forEach((line, i) => {
    if (fence) {
      if (!closes(line, fence)) {
        fence.body.push(dedent(line, fence.indent));
        return;
      }
      const kind = fence.info.toLowerCase();
      if (KINDS.has(kind)) {
        flush();
        out.push({ type: "visual", kind: kind as FencedKind, content: fence.body.join("\n") });
      } else {
        plain.push(...lines.slice(fence.start, i + 1));
      }
      fence = null;
      return;
    }
    const m = OPEN.exec(line);
    const marker = m?.[2];
    const rest = m?.[3] ?? "";
    // A backtick fence's info string can't contain a backtick (it would be inline code).
    if (m && marker && !(marker[0] === "`" && rest.includes("`"))) {
      fence = {
        indent: m[1]?.length ?? 0,
        char: marker[0] ?? "`",
        length: marker.length,
        info: rest.trim().split(/\s+/)[0] ?? "",
        start: i,
        body: [],
      };
      return;
    }
    plain.push(line);
  });
  // Unclosed: still streaming (or never closed); it stays markdown.
  if (fence) plain.push(...lines.slice((fence as Fence).start));
  flush();
  return out;
}

/** Just the visuals, for callers that only need to know what a reply would show. */
export function findFencedVisuals(markdown: string): { kind: FencedKind; content: string }[] {
  return splitFencedVisuals(markdown).flatMap((s) =>
    s.type === "visual" ? [{ kind: s.kind, content: s.content }] : [],
  );
}
