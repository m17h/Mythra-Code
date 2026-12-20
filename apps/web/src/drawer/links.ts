/**
 * Clickable links in Run output and the terminal (protocol.md §5.8): URLs and file paths. This is
 * the web view's copy of the engine's detector (packages/exec/src/links.ts, which fills
 * `RunSession.links` for agents); it works on visible text, so both the Run log (already free of
 * escape codes) and xterm's buffer lines can use it. M2.8's timeline detector hadn't merged when
 * this was written; when it does, the two should become one.
 *
 * No Node here: paths are resolved with the small helpers below, and the platform comes from the
 * checkout's own path (a drive letter means Windows), never from a provider or a user agent.
 */
export interface Link {
  kind: "url" | "file";
  /** The text as shown. */
  text: string;
  /** A URL to open, or an absolute path. */
  target: string;
  line?: number;
  column?: number;
}

export interface FoundLink extends Link {
  /** Index into the text that was searched (UTF-16 units). */
  start: number;
  end: number;
}

export interface LinkContext {
  /** The output's checkout: relative paths resolve against it. */
  cwd: string;
  /** For `~/...` paths; without it they aren't links. */
  homeDir?: string;
}

const URL_RE = /\bhttps?:\/\/[^\s"'`<>\\^{|}]+/gi;
const BARE_HOST_RE =
  /(?<![\w./:@-])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?:\/[^\s"'`<>\\^{|}]*)?/gi;
const PATH_RE =
  /(?<![\w\\/.:~@$-])((?:[A-Za-z]:)?[\w.~@+\-\\/[\]$%#=]+)(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s?(\d+))?\))?/g;
const EXTENSION = /\.[A-Za-z][\w-]{0,15}$/;
const TRAILING = /[.,;:!?'"]$/;
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

export const isWindowsPath = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p);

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

/** Servers that listen on every interface print 0.0.0.0; browsers won't open it. */
function browserTarget(url: string): string {
  return url.replace(
    /^(https?:\/\/)?0\.0\.0\.0(?=[:/]|$)/i,
    (_m, scheme) => `${scheme ?? ""}localhost`,
  );
}

/** Joins and normalizes path segments (`.` and `..` folded) with the platform's separator. */
export function joinPath(win: boolean, base: string, rel: string): string {
  const sep = win ? "\\" : "/";
  const split = (p: string) => p.split(win ? /[\\/]+/ : /\/+/);
  const head = win ? (base.match(/^[A-Za-z]:/)?.[0] ?? "") : "";
  const parts: string[] = [];
  for (const seg of [...split(base.slice(head.length)), ...split(rel)]) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return `${head}${sep}${parts.join(sep)}`;
}

/** Classify a path-like token; returns the absolute target, or null when it isn't a file link. */
function resolvePath(token: string, hasLine: boolean, ctx: LinkContext): string | null {
  const win = isWindowsPath(ctx.cwd);
  // quirk: PLATFORM-010
  // UNC and device paths would make Windows sign in to a remote host when opened: never links.
  if (/^[\\/]{2}/.test(token)) return null;
  if (/^[A-Za-z]:/.test(token)) {
    if (!win || !/^[A-Za-z]:[\\/][^\\/]/.test(token)) return null;
    return joinPath(true, token, "");
  }
  if (/[\\/]{2}/.test(token)) return null;
  if (token.startsWith("~")) {
    if (!/^~[\\/]./.test(token) || !ctx.homeDir) return null;
    return joinPath(win, ctx.homeDir, token.slice(2));
  }
  if (token.startsWith("/") || (win && token.startsWith("\\"))) {
    if (win || !/^\/[^/]+\/./.test(token)) return null;
    return joinPath(false, token, "");
  }
  const hasSep = /[\\/]/.test(token);
  const explicit = /^\.{1,2}[\\/]./.test(token);
  const ext = EXTENSION.test(token);
  if (!(explicit || (hasSep && (ext || hasLine)) || (ext && hasLine))) return null;
  if (/^\.+$/.test(token.replace(/[\\/]/g, ""))) return null;
  return joinPath(win, ctx.cwd, token);
}

/** Links in a piece of visible text (no escape codes), in order. */
export function findLinks(text: string, ctx: LinkContext): FoundLink[] {
  const found: FoundLink[] = [];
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
      found.push({ kind: "url", text: url, target, start, end: start + url.length });
      mask(start, start + url.length);
    }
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
      kind: "file",
      text: text.slice(m.index, end),
      target,
      start: m.index,
      end,
      ...(line ? { line } : {}),
      ...(column ? { column } : {}),
    });
  }
  return found.sort((a, b) => a.start - b.start);
}
