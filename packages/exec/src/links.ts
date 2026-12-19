// Link detection for Run, terminal and check output: URLs and file paths the UI makes clickable.
// `detectLinks` is pure; `LinkDetector` feeds it a stream of chunks, holding back the last
// unfinished token (and any cut-off escape sequence) until the next chunk completes it.
import path from "node:path";
import type { DetectedLink } from "@mythra/protocol";
import { stripAnsi } from "./ansi.ts";

export interface LinkContext {
  /** The output's checkout: relative paths resolve against it. */
  cwd: string;
  /** Path rules. Default: the host's. */
  platform?: "win32" | "posix";
  /** For `~/...` paths; without it they aren't links. */
  homeDir?: string;
}

/** A detected link plus its extent in the raw stream (escape codes inside the link included). */
export interface LinkSpan extends DetectedLink {
  /** Raw stream offset, counted in UTF-16 units of the strings fed in. */
  offset: number;
  length: number;
}

const URL_RE = /\bhttps?:\/\/[^\s"'`<>\\^{|}]+/gi;
const BARE_HOST_RE =
  /(?<![\w./:@-])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?:\/[^\s"'`<>\\^{|}]*)?/gi;
const FILE_URL_RE =
  /\bfile:\/\/(?:localhost)?(\/[^\s"'`<>()]*?)(?::(\d+)(?::(\d+))?)?(?=[\s"'`<>()]|$)/gi;
const PATH_RE =
  /(?<![\w\\/.:~@$-])((?:[A-Za-z]:)?[\w.~@+\-\\/[\]$%#=]+)(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s?(\d+))?\))?/g;
const EXTENSION = /\.[A-Za-z][\w-]{0,15}$/;
const TRAILING = /[.,;:!?'"]$/;
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function positive(s: string | undefined): number | undefined {
  if (s === undefined) return undefined;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** Drop trailing punctuation and unbalanced closing brackets from a URL. */
function trimUrl(url: string): string {
  let u = url;
  for (;;) {
    const last = u.at(-1);
    if (last === undefined) return u;
    if (TRAILING.test(last)) {
      u = u.slice(0, -1);
      continue;
    }
    const pair = CLOSERS[last];
    if (pair && u.split(pair).length < u.split(last).length) {
      u = u.slice(0, -1);
      continue;
    }
    return u;
  }
}

function browserTarget(url: string): string {
  // Servers that listen on every interface print 0.0.0.0; browsers won't open it.
  return url.replace(
    /^(https?:\/\/)?0\.0\.0\.0(?=[:/]|$)/i,
    (_m, scheme) => `${scheme ?? ""}localhost`,
  );
}

interface Found {
  start: number;
  end: number;
  link: Omit<DetectedLink, "offset">;
}

/** Classify a path-like token; returns the absolute target or null when it isn't a file link. */
function resolvePath(token: string, hasLine: boolean, ctx: LinkContext): string | null {
  const win = (ctx.platform ?? (process.platform === "win32" ? "win32" : "posix")) === "win32";
  const p = win ? path.win32 : path.posix;
  // quirk: PLATFORM-010
  // UNC and device paths would make Windows sign in to a remote host when opened: never links.
  if (/^[\\/]{2}/.test(token)) return null;
  if (/^[A-Za-z]:/.test(token)) {
    if (!win || !/^[A-Za-z]:[\\/][^\\/]/.test(token)) return null;
    return p.normalize(token);
  }
  if (/^[A-Za-z]:|[\\/]{2}/.test(token)) return null;
  if (token.startsWith("~")) {
    if (!/^~[\\/]./.test(token) || !ctx.homeDir) return null;
    return p.join(ctx.homeDir, token.slice(2));
  }
  if (token.startsWith("/") || (win && token.startsWith("\\"))) {
    if (win || !/^\/[^/]+\/./.test(token)) return null;
    return p.normalize(token);
  }
  const hasSep = /[\\/]/.test(token);
  const explicit = /^\.{1,2}[\\/]./.test(token);
  const ext = EXTENSION.test(token);
  if (!(explicit || (hasSep && (ext || hasLine)) || (ext && hasLine))) return null;
  if (/^\.+$/.test(token.replace(/[\\/]/g, ""))) return null;
  return p.resolve(ctx.cwd, token);
}

/** Links in already-stripped text. Indices are into `text`. */
function findLinks(text: string, ctx: LinkContext): Found[] {
  const found: Found[] = [];
  let masked = text;
  const mask = (start: number, end: number) => {
    masked = masked.slice(0, start) + " ".repeat(end - start) + masked.slice(end);
  };

  for (const re of [URL_RE, BARE_HOST_RE]) {
    for (const m of masked.matchAll(re)) {
      const url = trimUrl(m[0]);
      if (!url || /^https?:\/\/$/i.test(url)) continue;
      const start = m.index;
      const target = browserTarget(/^https?:/i.test(url) ? url : `http://${url}`);
      found.push({ start, end: start + url.length, link: { kind: "url", text: url, target } });
      mask(start, start + url.length);
    }
  }

  for (const m of masked.matchAll(FILE_URL_RE)) {
    let raw = decodeURIComponentSafe(m[1] ?? "");
    const win = (ctx.platform ?? (process.platform === "win32" ? "win32" : "posix")) === "win32";
    if (win) raw = raw.replace(/^\/(?=[A-Za-z]:)/, "");
    const target = resolvePath(raw, false, ctx);
    if (target === null || !path.isAbsolute(raw)) continue;
    const line = positive(m[2]);
    const column = positive(m[3]);
    found.push({
      start: m.index,
      end: m.index + m[0].length,
      link: {
        kind: "file",
        text: m[0],
        target,
        ...(line ? { line } : {}),
        ...(column ? { column } : {}),
      },
    });
    mask(m.index, m.index + m[0].length);
  }

  for (const m of masked.matchAll(PATH_RE)) {
    let token = m[1] ?? "";
    let lineText = m[2] ?? m[4];
    let colText = m[3] ?? m[5];
    let end = m.index + m[0].length;
    // Trailing punctuation belongs to the sentence, and then any `:line` can't follow it.
    if (lineText === undefined) {
      while (token.length > 0 && TRAILING.test(token.at(-1) as string)) token = token.slice(0, -1);
      end = m.index + token.length;
    }
    if (/\]$/.test(token) && !token.includes("[")) {
      token = token.slice(0, -1);
      end = m.index + token.length;
      lineText = undefined;
      colText = undefined;
    }
    const line = positive(lineText);
    const target = resolvePath(token, line !== undefined, ctx);
    if (target === null) continue;
    const column = line ? positive(colText) : undefined;
    found.push({
      start: m.index,
      end,
      link: {
        kind: "file",
        text: text.slice(m.index, end),
        target,
        ...(line ? { line } : {}),
        ...(column ? { column } : {}),
      },
    });
  }
  return found.sort((a, b) => a.start - b.start);
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function toSpans(raw: string, ctx: LinkContext, base: number, limit?: number): LinkSpan[] {
  const { visible, map } = stripAnsi(raw);
  const text = limit === undefined ? visible : visible.slice(0, limit);
  return findLinks(text, ctx).map((f) => {
    const rawStart = map[f.start] as number;
    const rawEnd = (map[f.end - 1] as number) + 1;
    return { ...f.link, offset: base + rawStart, length: rawEnd - rawStart };
  });
}

/** Links in one piece of output. `baseOffset` is the raw offset of `raw[0]` in its stream. */
export function detectLinks(raw: string, ctx: LinkContext, baseOffset = 0): LinkSpan[] {
  return toSpans(raw, ctx, baseOffset);
}

export interface LinkDetectorOptions {
  /** Longest unfinished token held back before it is scanned anyway. Default 4096. */
  maxCarry?: number;
}

/** Stateful detection over a stream of chunks; a link split across chunks is found once, whole. */
export class LinkDetector {
  readonly #ctx: LinkContext;
  readonly #maxCarry: number;
  #carry = "";
  /** Stream offset of `#carry[0]`. */
  #base = 0;

  constructor(ctx: LinkContext, options: LinkDetectorOptions = {}) {
    this.#ctx = ctx;
    this.#maxCarry = options.maxCarry ?? 4096;
  }

  push(chunk: string): LinkSpan[] {
    const pending = this.#carry + chunk;
    const { visible, map, incompleteAt } = stripAnsi(pending);
    // Tokens never contain whitespace, so everything up to the last whitespace is final.
    let cut = 0;
    for (const ws of [" ", "\n", "\r", "\t"]) cut = Math.max(cut, visible.lastIndexOf(ws) + 1);
    let carryFrom = cut < visible.length ? (map[cut] as number) : (incompleteAt ?? pending.length);
    if (pending.length - carryFrom > this.#maxCarry) {
      // A runaway token (or escape sequence): scan it as it is and hold nothing back.
      cut = visible.length;
      carryFrom = pending.length;
    }
    const spans = toSpans(pending, this.#ctx, this.#base, cut);
    this.#carry = pending.slice(carryFrom);
    this.#base += carryFrom;
    return spans;
  }

  /** Scan whatever is held back (call when the output ends). */
  flush(): LinkSpan[] {
    const spans = toSpans(this.#carry, this.#ctx, this.#base);
    this.#base += this.#carry.length;
    this.#carry = "";
    return spans;
  }
}
