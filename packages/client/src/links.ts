// Link detection for output the UI shows: command output in the timeline (M2.8), Run output and the
// terminal (M3.13). protocol.md §5.8 puts it here so every output view finds the same links. It
// mirrors the engine's detector (packages/exec/src/links.ts) but resolves nothing: a file link keeps
// the path as written, and `host.openInEditor` resolves it against the output's checkout. Input is
// visible text (escape sequences already removed); offsets index into it.

export interface TextLink {
  kind: "url" | "file";
  /** Where the link starts in the text, in UTF-16 units. */
  start: number;
  end: number;
  /** An http(s) URL to open, or a path exactly as written (relative to the checkout or absolute). */
  target: string;
  line?: number;
  column?: number;
}

const URL_RE = /\bhttps?:\/\/[^\s"'`<>\\^{|}]+/gi;
const BARE_HOST_RE =
  /(?<![\w./:@-])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?:\/[^\s"'`<>\\^{|}]*)?/gi;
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

/** Drops trailing punctuation and unbalanced closing brackets, which belong to the sentence. */
function trimUrl(url: string): string {
  let u = url;
  for (;;) {
    const last = u.at(-1);
    if (last === undefined) return u;
    const pair = CLOSERS[last];
    if (TRAILING.test(last) || (pair && u.split(pair).length < u.split(last).length)) {
      u = u.slice(0, -1);
      continue;
    }
    return u;
  }
}

/** Servers listening on every interface print 0.0.0.0, which browsers won't open. */
const browserTarget = (url: string) =>
  url.replace(/^(https?:\/\/)?0\.0\.0\.0(?=[:/]|$)/i, (_m, scheme) => `${scheme ?? ""}localhost`);

/** Whether a path-like token is a file link. Same rules as the engine's detector. */
function isFileToken(token: string, hasLine: boolean): boolean {
  // UNC and device paths would make Windows sign in to a remote host when opened: never links.
  if (/^[\\/]{2}/.test(token)) return false;
  if (/^[A-Za-z]:/.test(token)) return /^[A-Za-z]:[\\/][^\\/]/.test(token);
  if (/[\\/]{2}/.test(token)) return false;
  if (token.startsWith("~")) return false; // the engine has no home to resolve it against here
  if (token.startsWith("/")) return /^\/[^/]+\/./.test(token);
  if (/^\.+$/.test(token.replace(/[\\/]/g, ""))) return false;
  const hasSep = /[\\/]/.test(token);
  const explicit = /^\.{1,2}[\\/]./.test(token);
  const ext = EXTENSION.test(token);
  return explicit || (hasSep && (ext || hasLine)) || (ext && hasLine);
}

/** URLs and file paths in one piece of visible text, in order, never overlapping. */
export function detectTextLinks(text: string): TextLink[] {
  const found: TextLink[] = [];
  let masked = text;
  const mask = (start: number, end: number) => {
    masked = masked.slice(0, start) + " ".repeat(end - start) + masked.slice(end);
  };

  for (const re of [URL_RE, BARE_HOST_RE]) {
    for (const m of masked.matchAll(re)) {
      const url = trimUrl(m[0]);
      if (!url || /^https?:\/\/$/i.test(url)) continue;
      const target = browserTarget(/^https?:/i.test(url) ? url : `http://${url}`);
      found.push({ kind: "url", start: m.index, end: m.index + url.length, target });
      mask(m.index, m.index + url.length);
    }
  }

  for (const m of masked.matchAll(PATH_RE)) {
    let token = m[1] ?? "";
    let lineText = m[2] ?? m[4];
    let colText = m[3] ?? m[5];
    let end = m.index + m[0].length;
    // Trailing punctuation belongs to the sentence, and then no `:line` can follow it.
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
    if (!token || !isFileToken(token, line !== undefined)) continue;
    const column = line ? positive(colText) : undefined;
    found.push({
      kind: "file",
      start: m.index,
      end,
      target: token,
      ...(line ? { line } : {}),
      ...(column ? { column } : {}),
    });
  }
  return found.sort((a, b) => a.start - b.start);
}
