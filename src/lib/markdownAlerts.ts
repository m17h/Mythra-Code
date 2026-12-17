/**
 * GitHub-style alerts (03 P10): a blockquote that opens with `[!NOTE]`,
 * `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` renders as a callout
 * `<div class="md-alert md-alert-note" role="note">` with a title line. The
 * marker is removed; everything else stays ordinary Markdown. No dependency:
 * a small visitor over the mdast (works before or after remark-breaks).
 */

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

const KINDS: Record<string, string> = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution" };
const MARKER = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n)?/i;

function convert(quote: MdNode): void {
  const first = quote.children?.[0];
  const text = first?.type === "paragraph" ? first.children?.[0] : undefined;
  if (!first || text?.type !== "text" || !text.value) return;
  const match = MARKER.exec(text.value);
  if (!match) return;
  const kind = match[1].toUpperCase();
  text.value = text.value.slice(match[0].length);
  const rest = first.children!;
  if (!text.value) rest.shift();
  // remark-breaks turns the marker's newline into a break node.
  if (rest[0]?.type === "break") rest.shift();
  if (!rest.length) quote.children!.shift();
  quote.data = { ...quote.data, hName: "div", hProperties: { className: ["md-alert", `md-alert-${kind.toLowerCase()}`], role: "note" } };
  quote.children!.unshift({
    type: "paragraph",
    data: { hName: "p", hProperties: { className: ["md-alert-title"] } },
    children: [{ type: "text", value: KINDS[kind] }],
  });
}

function visit(node: MdNode): void {
  if (node.type === "blockquote") convert(node);
  for (const child of node.children ?? []) visit(child);
}

export function remarkAlerts() {
  return (tree: MdNode) => visit(tree);
}
