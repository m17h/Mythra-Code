// Inline markdown: code spans, emphasis, strikethrough, underline and highlight (marks.ts), links,
// autolinks and hard breaks, as React nodes. Only web links (WebLink.tsx) and files the engine finds (FileLinks.tsx) become links, and the engine
// opens them (`host.openUrl`, `host.reveal`), never the app's own window.
import type { ReactNode } from "react";
import { CodeSpan, FileLink } from "./FileLinks.tsx";
import { barePath, codePath, linkPath } from "./fileRef.ts";
import { closeDelim, codeEnd, emphasisAt, opensPhrase, runEnd, tagAt } from "./marks.ts";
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

/**
 * `openUrl` null: these are a link's own words, and nothing in them is another link. `tail`: more of
 * it is still being written, so a mark that isn't closed yet is drawn as far as it goes, instead of
 * showing its `**` or `<mark>` until the end arrives.
 */
export function renderInline(
  s: string,
  openUrl: OpenUrl | null,
  key = "i",
  tail = false,
): ReactNode[] {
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
      const inner = runEnd(s, i, "`");
      const end = codeEnd(s, i);
      if (end !== -1) {
        const body = s.slice(inner, end - (inner - i)).replace(/\n/g, " ");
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
        i = end;
        continue;
      }
      // Code that's still being written: nothing in it is a mark or a link yet.
      const to = tail ? s.length : inner;
      buf += s.slice(i, to);
      i = to;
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
    if (/^~~[^\s~]/.test(rest)) {
      const j = closeDelim(s, "~~", i);
      if (j !== -1) {
        node(<del key={k()}>{renderInline(s.slice(i + 2, j), openUrl, k())}</del>);
        i = j + 2;
        continue;
      }
    }
    if (c === "<") {
      const m = tagAt(s, i);
      if (m && (m.end !== -1 || tail)) {
        const open = m.end === -1;
        const words = renderInline(s.slice(m.from, open ? s.length : m.end), openUrl, k(), open);
        node(<m.tag key={k()}>{words}</m.tag>);
        i = m.next;
        continue;
      }
    }
    if (c === "*" || c === "_") {
      const m = emphasisAt(s, i);
      if (m) {
        const Tag = m.size === 2 ? "strong" : "em";
        node(<Tag key={k()}>{renderInline(s.slice(i + m.size, m.end), openUrl, k())}</Tag>);
        i = m.end + m.size;
        continue;
      }
      const open = tail && c === "*" ? opensPhrase(s, i) : 0;
      if (open) {
        const words = renderInline(s.slice(i + open), openUrl, k(), true);
        const inner = open === 1 ? words : <strong key={k()}>{words}</strong>;
        node(open === 2 ? inner : <em key={k()}>{inner}</em>);
        break;
      }
      const to = runEnd(s, i, c);
      buf += s.slice(i, to);
      i = to;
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
