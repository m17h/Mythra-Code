/**
 * Clickable links in Run output and the terminal (protocol.md §5.8). Detection is the shared
 * `detectTextLinks` in @mythra/client (the timeline uses the same one); this file only turns a file
 * link's path, as written, into an absolute path in the output's checkout, because the shell's
 * open-in-editor takes an absolute path.
 *
 * No Node here: paths are joined by the small helper below, and the platform comes from the
 * checkout's own path (a drive letter means Windows), never from a provider or a user agent.
 */
import { detectTextLinks } from "@mythra/client";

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
}

const isWindowsPath = (p: string) => /^[A-Za-z]:[\\/]/.test(p);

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

/** A detected path as an absolute one in the checkout, or null when it can't be one there. */
function resolvePath(path: string, cwd: string): string | null {
  if (!cwd) return null;
  const win = isWindowsPath(cwd);
  if (/^[A-Za-z]:/.test(path)) return win ? joinPath(true, path, "") : null;
  if (path.startsWith("/") || path.startsWith("\\")) return win ? null : joinPath(false, path, "");
  return joinPath(win, cwd, path);
}

/** Links in a piece of visible text (no escape codes), in order, file paths made absolute. */
export function findLinks(text: string, ctx: LinkContext): FoundLink[] {
  const out: FoundLink[] = [];
  for (const l of detectTextLinks(text)) {
    const target = l.kind === "url" ? l.target : resolvePath(l.target, ctx.cwd);
    if (target === null) continue;
    out.push({
      kind: l.kind,
      text: text.slice(l.start, l.end),
      target,
      start: l.start,
      end: l.end,
      ...(l.line ? { line: l.line } : {}),
      ...(l.column ? { column: l.column } : {}),
    });
  }
  return out;
}
