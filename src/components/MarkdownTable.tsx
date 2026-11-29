import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { Element, ElementContent } from "hast";
import type { ExtraProps } from "react-markdown";
import { Check, Clipboard, FileText, Maximize2, X } from "lucide-react";
import { containTab } from "../hooks/useModalFocus";
import "./MarkdownTable.css";

type Align = "left" | "center" | "right" | undefined;
type Row = { header: boolean; cells: Element[] };
type CellLayout = { minCh: number; numeric: boolean };

const isElement = (node: ElementContent | undefined): node is Element => node?.type === "element";
const isCell = (node: ElementContent): node is Element => isElement(node) && (node.tagName === "th" || node.tagName === "td");

function tableRows(table: Element): Row[] {
  const rows: Row[] = [];
  const visit = (parent: Element, header: boolean) => {
    for (const child of parent.children) {
      if (!isElement(child)) continue;
      if (child.tagName === "thead") visit(child, true);
      else if (child.tagName === "tbody" || child.tagName === "tfoot") visit(child, false);
      else if (child.tagName === "tr") rows.push({ header, cells: child.children.filter(isCell) });
    }
  };
  visit(table, false);
  return rows;
}

function plainText(node: ElementContent): string {
  if (node.type === "text") return node.value;
  if (!isElement(node)) return "";
  if (node.tagName === "br") return " ";
  if (node.tagName === "img") return String(node.properties.alt ?? "");
  return node.children.map(plainText).join("");
}

function inlineCode(text: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return /^`|`$/.test(text) ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * Literal text as Markdown that reads back as the same text: characters that
 * would start formatting, links, code, HTML or entities are escaped, and
 * pipes so the cell stays one cell. An underscore inside a word can't start
 * emphasis and stays as is, so `snake_case` copies cleanly.
 */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_~[\]|]|<(?=[a-z/!?])|&(?=#?\w+;)/gi, (char: string, index: number) =>
    char === "_" && WORD_CHAR.test(text[index - 1] ?? "") && WORD_CHAR.test(text[index + 1] ?? "") ? char : `\\${char}`,
  ).replace(/\n/g, " ");
}

/** A cell's content back as GFM inline Markdown. */
function markdownText(node: ElementContent): string {
  if (node.type === "text") return escapeMarkdown(node.value);
  if (!isElement(node)) return "";
  const inner = () => node.children.map(markdownText).join("");
  switch (node.tagName) {
    case "code": return inlineCode(plainText(node)).replace(/\|/g, "\\|");
    case "strong": return `**${inner()}**`;
    case "em": return `*${inner()}*`;
    case "del": return `~~${inner()}~~`;
    case "br": return "<br>";
    case "a": {
      const href = typeof node.properties.href === "string" ? node.properties.href : "";
      // A link labelled with its own absolute address as plain text: an
      // angle-bracket autolink keeps the address exact (a bare one can lose
      // trailing punctuation). Relative paths aren't autolinks, so they keep
      // the explicit form.
      const only = node.children.length === 1 ? node.children[0] : undefined;
      if (href && only?.type === "text" && only.value === href && /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*$/.test(href)) return `<${href.replace(/\|/g, "\\|")}>`;
      return href ? `[${inner()}](${href.replace(/\|/g, "\\|")})` : inner();
    }
    case "img": return `![${escapeMarkdown(String(node.properties.alt ?? ""))}](${String(node.properties.src ?? "").replace(/\|/g, "\\|")})`;
    case "input": return node.properties.checked ? "[x] " : "[ ] ";
    default: return inner();
  }
}

const cellPlain = (cell: Element | undefined) => (cell ? plainText(cell) : "").replace(/\s+/g, " ").trim();
const cellMarkdown = (cell: Element | undefined) => (cell ? cell.children.map(markdownText).join("") : "").trim();
const cellAlign = (cell: Element | undefined): Align => {
  const align = cell?.properties.align;
  return align === "left" || align === "center" || align === "right" ? align : undefined;
};
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function tableMarkdown(rows: Row[]): string {
  const width = Math.max(0, ...rows.map((row) => row.cells.length));
  if (!width) return "";
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const pad = (row: Row) => Array.from({ length: width }, (_, index) => cellMarkdown(row.cells[index]));
  const head = rows.find((row) => row.header) ?? rows[0]!;
  const rule = Array.from({ length: width }, (_, index) => {
    const align = cellAlign(head.cells[index]);
    return align === "center" ? ":---:" : align === "right" ? "---:" : align === "left" ? ":---" : "---";
  });
  return [line(pad(head)), line(rule), ...rows.filter((row) => row !== head).map((row) => line(pad(row)))].join("\n");
}

/** Tab-separated text for spreadsheets, plus a plain HTML table for documents. */
function tableClipboard(rows: Row[]): { text: string; html: string } {
  const text = rows.map((row) => row.cells.map((cell) => cellPlain(cell).replace(/\t/g, " ")).join("\t")).join("\n");
  const html = `<table>${rows.map((row) => `<tr>${row.cells.map((cell) => {
    const tag = row.header ? "th" : "td";
    const align = cellAlign(cell);
    return `<${tag}${align ? ` style="text-align:${align}"` : ""}>${escapeHtml(cellPlain(cell))}</${tag}>`;
  }).join("")}</tr>`).join("")}</table>`;
  return { text, html };
}

async function writeClipboard(text: string, html?: string): Promise<void> {
  if (html && typeof ClipboardItem !== "undefined" && typeof navigator.clipboard.write === "function") {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      })]);
      return;
    } catch { /* Plain text below. */ }
  }
  await navigator.clipboard.writeText(text);
}

// A cell value at most this long stays on one line; a longer one wraps, but
// its column keeps a readable width and never demands more than the cap
// (long URLs, paths and hashes then break instead of widening the table).
const ONE_LINE_CHARS = 18;
const WRAPPED_MIN_CHARS = 12;
const MIN_CHARS_CAP = 24;
const HEADER_WORD_CAP = 20;
const NUMERIC = /^[(\s]*[-+−–]?\s*[$€£¥]?\s*\d[\d,._ ]*(?:\.\d+)?\s*(?:%|[kmbx×]|ms|s|min|h|[kmgt]i?b)?\s*\)?$/i;
const PLACEHOLDER = /^(?:|[-–—]|n\/a|—)$/i;
const longestWord = (text: string) => Math.max(0, ...text.split(/\s+/).map((word) => [...word].length));

/**
 * Per-cell minimum widths from the column's content, so no column collapses
 * to a letter per line while the table can still fit the reading column.
 * Keyed by the cells' own hast nodes, which react-markdown hands to th/td.
 */
function columnLayout(rows: Row[]): WeakMap<Element, CellLayout> {
  const layout = new WeakMap<Element, CellLayout>();
  const width = Math.max(0, ...rows.map((row) => row.cells.length));
  for (let column = 0; column < width; column++) {
    const head = rows.filter((row) => row.header).map((row) => cellPlain(row.cells[column]));
    const body = rows.filter((row) => !row.header).map((row) => cellPlain(row.cells[column]));
    const values = body.filter((value) => !PLACEHOLDER.test(value));
    const numeric = values.length > 0 && values.every((value) => NUMERIC.test(value));
    const longest = Math.max(0, ...body.map((value) => [...value].length));
    let minCh = numeric || longest <= ONE_LINE_CHARS
      ? longest
      : Math.min(MIN_CHARS_CAP, Math.max(WRAPPED_MIN_CHARS, Math.max(0, ...body.map(longestWord))));
    minCh = Math.max(minCh, Math.min(HEADER_WORD_CAP, Math.max(0, ...head.map(longestWord))), 2);
    minCh = Math.min(minCh, MIN_CHARS_CAP);
    for (const row of rows) {
      const cell = row.cells[column];
      if (cell) layout.set(cell, { minCh, numeric: numeric && !row.header });
    }
  }
  return layout;
}

const TableLayout = createContext<WeakMap<Element, CellLayout> | null>(null);

function useCellProps(node: Element | undefined, style: CSSProperties | undefined) {
  const layout = useContext(TableLayout);
  const cell = node ? layout?.get(node) : undefined;
  if (!cell) return { style };
  return {
    // Engines differ on whether a cell's min-width includes its padding;
    // counting the padding in keeps the text width at least `minCh` in both.
    style: { ...style, minWidth: `calc(${cell.minCh}ch + 24px)` },
    ...(cell.numeric ? { "data-numeric": "" } : {}),
  };
}

export function MarkdownTh({ node, style, ...props }: ComponentProps<"th"> & ExtraProps) {
  return <th {...props} {...useCellProps(node, style)} />;
}

export function MarkdownTd({ node, style, ...props }: ComponentProps<"td"> & ExtraProps) {
  return <td {...props} {...useCellProps(node, style)} />;
}

const COMPACT_TABLE_PX = 360;

type Overflow = { start: boolean; end: boolean; bottom: boolean; tall: boolean };
const NO_OVERFLOW: Overflow = { start: false, end: false, bottom: false, tall: false };

/** Which edges of a scroller have content beyond them, kept current through scrolling and resizing. */
function useScrollEdges(ref: RefObject<HTMLElement | null>, contentRef: RefObject<HTMLElement | null>): Overflow {
  const [edges, setEdges] = useState(NO_OVERFLOW);
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const measure = () => {
      const start = scroller.scrollLeft > 1;
      const end = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
      const bottom = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
      const tall = scroller.scrollHeight > scroller.clientHeight + 1;
      setEdges((current) => current.start === start && current.end === end && current.bottom === bottom && current.tall === tall ? current : { start, end, bottom, tall });
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    if (contentRef.current) observer?.observe(contentRef.current);
    return () => {
      scroller.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [ref, contentRef]);
  return edges;
}

function supportsModalDialog(): boolean {
  return typeof HTMLDialogElement !== "undefined" && typeof HTMLDialogElement.prototype.showModal === "function";
}

function TableFrame({ children, label, overlay }: { children: ReactNode; label: string; overlay?: boolean }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const edges = useScrollEdges(scrollRef, tableRef);
  const scrollable = edges.start || edges.end || edges.tall;
  return <div className={`md-table-frame${overlay ? " md-table-frame-overlay" : ""}`}
    data-overflow-start={edges.start || undefined} data-overflow-end={edges.end || undefined} data-overflow-bottom={edges.bottom || undefined} data-tall={edges.tall || undefined}>
    {/* A scrollable region must be reachable by keyboard to be scrolled. */}
    <div ref={scrollRef} className="md-table-scroll" tabIndex={scrollable ? 0 : undefined} role={scrollable ? "region" : undefined} aria-label={scrollable ? label : undefined}>
      <table ref={tableRef}>{children}</table>
    </div>
    <span className="md-table-edge md-table-edge-start" aria-hidden="true" />
    <span className="md-table-edge md-table-edge-end" aria-hidden="true" />
    <span className="md-table-edge md-table-edge-bottom" aria-hidden="true" />
  </div>;
}

/**
 * A Markdown table: scrolls sideways inside its own rounded frame instead of
 * clipping, shows edge shadows where more columns are, keeps its header in
 * view when tall, and offers Copy (spreadsheet/document), Markdown and a
 * full-window view. `flushDisplay` shows all received text before copying a
 * reply that is still being presented.
 */
export function MarkdownTable({ node, children, flushDisplay }: ComponentProps<"table"> & ExtraProps & { flushDisplay?: () => void }) {
  const rows = useMemo(() => node ? tableRows(node) : [], [node]);
  const layout = useMemo(() => columnLayout(rows), [rows]);
  // The newest rows, read after a flush re-renders synchronously.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const [copied, setCopied] = useState<"rich" | "markdown" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const timerRef = useRef(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const canExpand = supportsModalDialog();
  // A narrow table keeps its actions beside it, so they never cover its header.
  const rootRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => setCompact(root.getBoundingClientRect().width < COMPACT_TABLE_PX);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(root);
    return () => observer?.disconnect();
  }, []);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const copy = useCallback((kind: "rich" | "markdown") => {
    flushDisplay?.();
    const current = rowsRef.current;
    const write = kind === "markdown" ? writeClipboard(tableMarkdown(current)) : (() => {
      const { text, html } = tableClipboard(current);
      return writeClipboard(text, html);
    })();
    void write.then(() => {
      setCopied(kind);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(null), 1200);
    }, () => undefined);
  }, [flushDisplay]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !expanded) return;
    if (!dialog.open) dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, [expanded]);
  const dismiss = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
    else setExpanded(false);
  }, []);

  const bodyRows = rows.filter((row) => !row.header).length;
  const columns = Math.max(0, ...rows.map((row) => row.cells.length));
  const label = `Table, ${columns} column${columns === 1 ? "" : "s"}, ${bodyRows} row${bodyRows === 1 ? "" : "s"}`;
  const actions = (inDialog: boolean) => <>
    <button type="button" onClick={() => copy("rich")} title="Copy the table for a spreadsheet or document" aria-label={copied === "rich" ? "Table copied" : "Copy table"}>
      {copied === "rich" ? <Check size={12} aria-hidden="true" /> : <Clipboard size={12} aria-hidden="true" />}<span className="md-table-action-label">{copied === "rich" ? "Copied" : "Copy"}</span>
    </button>
    <button type="button" onClick={() => copy("markdown")} title="Copy the table as Markdown" aria-label={copied === "markdown" ? "Markdown copied" : "Copy table as Markdown"}>
      {copied === "markdown" ? <Check size={12} aria-hidden="true" /> : <FileText size={12} aria-hidden="true" />}<span className="md-table-action-label">Markdown</span>
    </button>
    {inDialog
      ? <button type="button" className="md-table-icon-button" onClick={dismiss} aria-label="Close table view" autoFocus><X size={14} aria-hidden="true" /></button>
      : canExpand && <button type="button" ref={expandRef} className="md-table-icon-button" aria-haspopup="dialog" title="Open the table in a larger view" aria-label="Expand table"
        onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); setExpanded(true); }}><Maximize2 size={12} aria-hidden="true" /></button>}
  </>;

  return <TableLayout.Provider value={layout}>
    <div className="md-table" ref={rootRef} data-compact={compact || undefined}>
      <TableFrame label={label}>{children}</TableFrame>
      <div className="md-table-toolbar">{actions(false)}</div>
      {canExpand && <dialog
        ref={dialogRef}
        className="md-table-dialog"
        aria-label={label}
        onClose={(event) => {
          if (event.currentTarget.open) return;
          setExpanded(false);
          expandRef.current?.focus({ preventScroll: true });
        }}
        onCancel={(event) => { event.preventDefault(); dismiss(); }}
        onKeyDown={(event) => {
          // Escape here closes the view; it must not also stop a running turn.
          event.stopPropagation();
          if (event.key === "Escape") { event.preventDefault(); dismiss(); }
          else if (event.key === "Tab") containTab(event.currentTarget, event.nativeEvent);
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
        }}
      >
        {expanded && <>
          <div className="md-table-dialog-header"><span>{label}</span>{actions(true)}</div>
          <TableFrame label={label} overlay>{children}</TableFrame>
        </>}
      </dialog>}
    </div>
  </TableLayout.Provider>;
}
