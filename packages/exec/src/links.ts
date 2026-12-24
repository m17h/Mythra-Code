// Link detection for Run, terminal and check output: URLs and file paths the UI makes clickable.
// `detectLinks` is pure; `LinkDetector` feeds it a stream of chunks, holding back the last
// unfinished token (and any cut-off escape sequence) until the next chunk completes it.
import path from "node:path";
import { type DetectedLink, FILE_EXTENSION, scanLinks } from "@mythra/protocol";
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

const isWindows = (ctx: LinkContext) =>
  (ctx.platform ?? (process.platform === "win32" ? "win32" : "posix")) === "win32";

/** Classify a path-like token; returns the absolute target or null when it isn't a file link. */
function resolvePath(token: string, hasLine: boolean, ctx: LinkContext): string | null {
  const win = isWindows(ctx);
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
  const ext = FILE_EXTENSION.test(token);
  if (!(explicit || (hasSep && (ext || hasLine)) || (ext && hasLine))) return null;
  if (/^\.+$/.test(token.replace(/[\\/]/g, ""))) return null;
  return p.resolve(ctx.cwd, token);
}

/** The target of a `file://` URL's path, or null when it isn't an absolute file. */
function resolveFileUrl(urlPath: string, ctx: LinkContext): string | null {
  let raw = decodeURIComponentSafe(urlPath);
  if (isWindows(ctx)) raw = raw.replace(/^\/(?=[A-Za-z]:)/, "");
  return (isWindows(ctx) ? path.win32 : path.posix).isAbsolute(raw)
    ? resolvePath(raw, false, ctx)
    : null;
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
  const found = scanLinks(text, {
    file: (token, hasLine) => resolvePath(token, hasLine, ctx),
    fileUrl: (urlPath) => resolveFileUrl(urlPath, ctx),
  });
  return found.map(({ start, end, ...link }) => {
    const rawStart = map[start] as number;
    const rawEnd = (map[end - 1] as number) + 1;
    const at = { offset: base + rawStart, length: rawEnd - rawStart };
    return { ...link, text: text.slice(start, end), ...at };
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
