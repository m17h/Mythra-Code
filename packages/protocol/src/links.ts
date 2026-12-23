// The scan behind every clickable link in output: where URLs and file paths start and end in visible
// text. The client draws them (packages/client/src/links.ts) and the engine lists them on a Run
// (packages/exec/src/links.ts), so both must find the same ones; which paths count, and what they
// resolve to, is each side's own. Offsets index into the text, in UTF-16 units.

export interface TextLink {
  kind: "url" | "file";
  /** Where the link starts in the text, in UTF-16 units. */
  start: number;
  end: number;
  /** An http(s) URL to open, or a file path. */
  target: string;
  line?: number;
  column?: number;
}

export interface LinkRules {
  /** The target of a path-like token, or null when it isn't a file link. */
  file(token: string, hasLine: boolean): string | null;
  /** The target of a `file://` URL's path (as written, still encoded); without it none are links. */
  fileUrl?(path: string): string | null;
}

const URL_RE = /\bhttps?:\/\/[^\s"'`<>\\^{|}]+/gi;
const BARE_HOST_RE =
  /(?<![\w./:@-])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?:\/[^\s"'`<>\\^{|}]*)?/gi;
const FILE_URL_RE =
  /\bfile:\/\/(?:localhost)?(\/[^\s"'`<>()]*?)(?::(\d+)(?::(\d+))?)?(?=[\s"'`<>()]|$)/gi;
const PATH_RE =
  /(?<![\w\\/.:~@$-])((?:[A-Za-z]:)?[\w.~@+\-\\/[\]$%#=]+)(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s?(\d+))?\))?/g;
const TRAILING = /[.,;:!?'"]$/;
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** Whether a path-like token ends in a file extension. */
export const FILE_EXTENSION = /\.[A-Za-z][\w-]{0,15}$/;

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

/** URLs and file paths in one piece of visible text, in order, never overlapping. */
export function scanLinks(text: string, rules: LinkRules): TextLink[] {
  const found: TextLink[] = [];
  let masked = text;
  const mask = (start: number, end: number) => {
    masked = masked.slice(0, start) + " ".repeat(end - start) + masked.slice(end);
  };
  const file = (start: number, end: number, target: string, line?: number, column?: number) =>
    found.push({
      kind: "file",
      start,
      end,
      target,
      ...(line ? { line } : {}),
      ...(column ? { column } : {}),
    });

  for (const re of [URL_RE, BARE_HOST_RE]) {
    for (const m of masked.matchAll(re)) {
      const url = trimUrl(m[0]);
      if (!url || /^https?:\/\/$/i.test(url)) continue;
      const target = browserTarget(/^https?:/i.test(url) ? url : `http://${url}`);
      found.push({ kind: "url", start: m.index, end: m.index + url.length, target });
      mask(m.index, m.index + url.length);
    }
  }

  if (rules.fileUrl) {
    for (const m of masked.matchAll(FILE_URL_RE)) {
      const target = rules.fileUrl(m[1] ?? "");
      if (target === null) continue;
      const end = m.index + m[0].length;
      file(m.index, end, target, positive(m[2]), positive(m[3]));
      mask(m.index, end);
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
    const target = token ? rules.file(token, line !== undefined) : null;
    if (target === null) continue;
    file(m.index, end, target, line, line ? positive(colText) : undefined);
  }
  return found.sort((a, b) => a.start - b.start);
}
