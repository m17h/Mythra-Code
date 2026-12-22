// A passage of an agent's reply (decisions/0017, 18): what a selection takes from it, as text, and
// where that text is again when the reply is on screen later. Only what the agent wrote counts: the
// controls inside a reply (a code block's head, a visual's frame) are neither quoted nor searched.
import { FEEDBACK_LIMITS, type FeedbackPassage } from "@mythra/protocol";

/** On the element that holds a reply's text: the reply's item id. */
export const REPLY = "data-reply";
const CONTROLS = "button, figcaption, iframe, figure:not(:has(pre)), [role='status']";
const BLOCKS = "p, pre, li, tr, blockquote, h3, h4, h5, h6";

export interface Picked {
  passage: FeedbackPassage;
  /** The part of the selection inside the reply. */
  range: Range;
  /** The selection runs upward: the end that moved is at the top. */
  up: boolean;
}

/**
 * What a selection offers for feedback: the part of it inside one agent's reply. One that strays into
 * your own message or the space around (a triple click does) is cut to the reply; one over two
 * replies offers nothing, since it isn't one passage.
 */
export function pick(selection: Selection | null, root: Element): Picked | null {
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const whole = selection.getRangeAt(0);
  let found: Picked | null = null;
  for (const reply of root.querySelectorAll(`[${REPLY}]`)) {
    if (!whole.intersectsNode(reply)) continue;
    const range = document.createRange();
    range.selectNodeContents(reply);
    if (reply.contains(whole.startContainer))
      range.setStart(whole.startContainer, whole.startOffset);
    if (reply.contains(whole.endContainer)) range.setEnd(whole.endContainer, whole.endOffset);
    const text = textOf(range, reply);
    if (!text) continue;
    if (found) return null;
    const itemId = reply.getAttribute(REPLY) as FeedbackPassage["itemId"];
    found = { passage: { itemId, text }, range, up: isUp(selection) };
  }
  return found;
}

function isUp({ anchorNode, anchorOffset, focusNode, focusOffset }: Selection): boolean {
  if (!anchorNode || !focusNode) return false;
  if (anchorNode === focusNode) return focusOffset < anchorOffset;
  return (anchorNode.compareDocumentPosition(focusNode) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
}

/** The agent's own text under `reply`, in order. */
function texts(reply: Element): Text[] {
  const out: Text[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) out.push(node as Text);
    else if (node === reply || !(node as Element).matches?.(CONTROLS))
      for (const child of node.childNodes) walk(child);
  };
  walk(reply);
  return out;
}

/** The range's text as it reads: paragraphs apart, a line per list item or row, code as it is. */
function textOf(range: Range, reply: Element): string {
  let out = "";
  let last: Text | null = null;
  for (const node of texts(reply)) {
    if (!range.intersectsNode(node)) continue;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.data.length;
    const part = node.data.slice(from, to);
    const text = node.parentElement?.closest("pre") ? part : part.replace(/\s+/g, " ");
    if (!text) continue;
    const between = last ? gap(last, node) : "";
    if (between) out = out.trimEnd();
    out += between + text;
    last = node;
  }
  // Not the first line's indent: in code it means something.
  return out.replace(/^(\s*\n)+/, "").trimEnd();
}

/** What separates two pieces of text: nothing in one block, a tab, a new line, or an empty line. */
function gap(a: Text, b: Text): string {
  const block = (n: Text) => n.parentElement?.closest(BLOCKS);
  const cell = (n: Text) => n.parentElement?.closest("td, th");
  if (block(a) === block(b)) return cell(a) === cell(b) ? "" : "\t";
  const list = a.parentElement?.closest("ul, ol, table");
  return list?.contains(b) ? "\n" : "\n\n";
}

/** Where the text of a range is. Not `getClientRects` on all of it: that has whole blocks in it too. */
export function rectsOf(range: Range): DOMRect[] {
  const top = range.commonAncestorContainer;
  const out: DOMRect[] = [];
  for (const node of top instanceof Text ? [top] : texts(top as Element)) {
    if (!range.intersectsNode(node)) continue;
    const part = document.createRange();
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    out.push(...part.getClientRects());
  }
  return out.filter((r) => r.width >= 1 && r.height >= 1);
}

const bare = (text: string) => text.replace(/\s+/g, "");

export function samePassage(a: FeedbackPassage, b: FeedbackPassage): boolean {
  return a.itemId === b.itemId && bare(a.text) === bare(b.text);
}

/** Where a passage is in its reply. White space may differ: only the letters have to match. */
export function findPassage(reply: Element, text: string): Range | null {
  const at: [Text, number][] = [];
  let all = "";
  for (const node of texts(reply)) {
    for (let i = 0; i < node.data.length; i++) {
      const c = node.data.charAt(i);
      if (/\s/.test(c)) continue;
      all += c;
      at.push([node, i]);
    }
  }
  const wanted = bare(text);
  const from = wanted ? all.indexOf(wanted) : -1;
  const start = at[from];
  const end = at[from + wanted.length - 1];
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start[0], start[1]);
  range.setEnd(end[0], end[1] + 1);
  return range;
}

/** Why a passage can't be attached, or undefined. */
export function refusePassage(p: FeedbackPassage, attached: number): string | undefined {
  if (p.text.length > FEEDBACK_LIMITS.passageChars)
    return "That's too long to quote. Select less of it";
  if (attached >= FEEDBACK_LIMITS.passages)
    return `A message takes ${FEEDBACK_LIMITS.passages} passages at most`;
  return;
}

/** The passage on one line, for a card. */
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 200);
