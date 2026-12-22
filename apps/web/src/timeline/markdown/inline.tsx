// Inline markdown: code spans, emphasis, strikethrough, links, autolinks and hard breaks, as React
// nodes. Only web links (WebLink.tsx) and files the engine finds (FileLinks.tsx) become links, and the engine
// opens them (`host.openUrl`, `host.reveal`), never the app's own window.
import type { ReactNode } from "react";
import { CodeSpan, FileLink } from "./FileLinks.tsx";
import { barePath, codePath, linkPath } from "./fileRef.ts";
import { type OpenUrl, WebLink } from "./WebLink.tsx";
import { bareUrl, trimUrl, webUrl } from "./webLink.ts";

export type { OpenUrl } from "./WebLink.tsx";

const PUNCT = /[!-/:-@[-`{-~]/;
/** What follows a link's text: `(target "title")`, the target in <> or with its brackets balanced. */
const TARGET = /^\(\s*(?:<([^<>\n]*)>|((?:[^\s()<>]|\([^\s()]*\))*))(?:\s+"[^"]*")?\s*\)/;

/** Index of the "]" closing the "[" at `from`, honouring nesting and escapes, or -1. */
function closeBracket(s: string, from: number): number {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") i++;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i;
  }
  return -1;
}

/** Where a delimiter run closes emphasis opened at `from`: non-space inside, or -1. */
function closeDelim(s: string, delim: string, from: number): number {
  const inner = from + delim.length;
  if (s[inner] === undefined || /\s/.test(s[inner] as string)) return -1;
  let j = s.indexOf(delim, inner + 1);
  while (j !== -1) {
    if (!/\s/.test(s[j - 1] as string) && s[j - 1] !== "\\") {
      // `*` alone mustn't close on half of a `**`.
      if (delim.length === 2 || s[j + 1] !== delim) return j;
      j = s.indexOf(delim, j + 2);
      continue;
    }
    j = s.indexOf(delim, j + 1);
  }
  return -1;
}

/** `openUrl` null: these are a link's own words, and nothing in them is another link. */
export function renderInline(s: string, openUrl: OpenUrl | null, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = "";
  let n = 0;
  const flush = () => {
    if (buf) out.push(buf);
    buf = "";
  };
  const node = (el: ReactNode) => {
    flush();
    out.push(el);
  };
  const k = () => `${key}.${n++}`;
  let i = 0;
  while (i < s.length) {
    const c = s[i] as string;
    const rest = s.slice(i);
    if (c === "\\" && i + 1 < s.length) {
      const next = s[i + 1] as string;
      if (next === "\n") {
        node(<br key={k()} />);
        i += 2;
        continue;
      }
      if (PUNCT.test(next)) {
        buf += next;
        i += 2;
        continue;
      }
    }
    if (c === "`") {
      const run = /^`+/.exec(rest)?.[0] ?? "`";
      const close = new RegExp(`(?<!\`)${run}(?!\`)`).exec(s.slice(i + run.length));
      if (close) {
        const body = s.slice(i + run.length, i + run.length + close.index).replace(/\n/g, " ");
        const trimmed = /^ .* $/.test(body) && body.trim() ? body.slice(1, -1) : body;
        // Agents write a running server's address as code: that is a link too.
        const url = openUrl && webUrl(trimmed);
        node(
          url ? (
            <WebLink key={k()} url={url} label={trimmed} openUrl={openUrl}>
              <code>{trimmed}</code>
            </WebLink>
          ) : (
            <CodeSpan key={k()} text={trimmed} />
          ),
        );
        i += run.length + close.index + run.length;
        continue;
      }
      buf += run;
      i += run.length;
      continue;
    }
    if (c === "[") {
      const end = closeBracket(s, i);
      const m = end !== -1 ? TARGET.exec(s.slice(end + 1)) : null;
      if (m) {
        const target = m[1] ?? m[2] ?? "";
        const url = webUrl(target);
        const words = s.slice(i + 1, end);
        const label = renderInline(words, null, k());
        node(
          !openUrl ? (
            <span key={k()}>{label}</span>
          ) : url ? (
            <WebLink key={k()} url={url} label={words} openUrl={openUrl}>
              {label}
            </WebLink>
          ) : (
            <FileLink key={k()} path={linkPath(target)}>
              <span>{label}</span>
            </FileLink>
          ),
        );
        i = end + 1 + m[0].length;
        continue;
      }
    }
    if (c === "<" && openUrl) {
      const m = /^<(https?:\/\/[^\s<>]+)>/i.exec(rest);
      const url = webUrl(m?.[1] ?? "");
      if (m?.[1] && url) {
        node(
          <WebLink key={k()} url={url} label={m[1]} openUrl={openUrl}>
            {m[1]}
          </WebLink>,
        );
        i += m[0].length;
        continue;
      }
    }
    if (openUrl && /[hl\d[]/i.test(c)) {
      const found = bareUrl(rest, s[i - 1] ?? "");
      if (found) {
        node(
          <WebLink key={k()} url={found.url} label={found.text} openUrl={openUrl}>
            {found.text}
          </WebLink>,
        );
        i += found.text.length;
        continue;
      }
    }
    if ((c === "/" || rest[1] === ":") && !/[\w./\\:]/.test(s[i - 1] ?? "")) {
      const found = barePath(rest);
      const path = found && trimUrl(found);
      if (path) {
        node(
          <FileLink key={k()} path={codePath(path)}>
            {path}
          </FileLink>,
        );
        i += path.length;
        continue;
      }
    }
    if (c === "~" && rest.startsWith("~~")) {
      const j = closeDelim(s, "~~", i);
      if (j !== -1) {
        node(<del key={k()}>{renderInline(s.slice(i + 2, j), openUrl, k())}</del>);
        i = j + 2;
        continue;
      }
    }
    if (c === "*" || c === "_") {
      // Intraword underscores (snake_case) are never emphasis.
      const wordBefore = c === "_" && /\w/.test(s[i - 1] ?? "");
      const double = s[i + 1] === c ? c + c : null;
      if (!wordBefore) {
        if (double) {
          const j = closeDelim(s, double, i);
          if (j !== -1 && !(c === "_" && /\w/.test(s[j + 2] ?? ""))) {
            node(<strong key={k()}>{renderInline(s.slice(i + 2, j), openUrl, k())}</strong>);
            i = j + 2;
            continue;
          }
        }
        const j = closeDelim(s, c, i);
        if (j !== -1 && !(c === "_" && /\w/.test(s[j + 1] ?? ""))) {
          node(<em key={k()}>{renderInline(s.slice(i + 1, j), openUrl, k())}</em>);
          i = j + 1;
          continue;
        }
      }
      buf += double ?? c;
      i += double ? 2 : 1;
      continue;
    }
    if (c === "\n") {
      if (buf.endsWith("  ")) {
        buf = buf.trimEnd();
        node(<br key={k()} />);
      } else buf += "\n";
      i++;
      continue;
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}
