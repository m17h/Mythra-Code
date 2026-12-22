// Pictures from the project in a page (`mythra_show`, protocol.md §5.5a). A page's frame can load
// nothing, so the engine puts each picture the page names by path inside it, as a `data:` URL, before the
// page is stored. A path is read under the same rules as a file link (files/locate.ts): only a real file
// in the thread's checkout or project, every link and junction resolved. What it is comes from its
// bytes, and it only ever goes where a picture goes, so an SVG in it runs no script and loads nothing.
import { Buffer } from "node:buffer";
import { open } from "node:fs/promises";
import { VISUAL_LIMITS } from "@mythra/protocol";
import { sniffImage } from "./sniff.ts";

/** Finds paths as `files.locate` does: only what exists where the thread may read comes back. */
export type Locate = (
  paths: readonly string[],
) => Promise<readonly { path: string; fullPath: string; dir: boolean }[]>;

export interface Embedded {
  html: string;
  /** For the agent: which pictures aren't in the page, and why. */
  notes: string[];
}

/** Addresses looked up on disk for one page; nobody names more. */
const LOOKUPS = 200;
const CSS_URL = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]*))\s*\)/gi;
const attribute = (tag: string, name: string) => {
  const m = new RegExp(`(\\s${name}\\s*=\\s*)(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m && { all: m[0], before: m[1] ?? "", value: m[2] ?? m[3] ?? m[4] ?? "" };
};
const decoded = (s: string) =>
  s.replace(/&(amp|quot|#39|lt|gt);/g, (_, e: string) => {
    return { amp: "&", quot: '"', "#39": "'", lt: "<", gt: ">" }[e] ?? "";
  });
const escaped = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

/** The paths a picture's address could mean, best first (none for a network share); null when it isn't a file's. */
export function pathsOf(raw: string): string[] | null {
  let s = decoded(raw).trim();
  if (!s || s.startsWith("#") || s.startsWith("//") || /\$\{|\{\{|<%/.test(s)) return null;
  const file = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(s);
  if (file) s = (file[1] ?? "").replace(/^\/(?=[A-Za-z]:)/, "");
  else if (/^[a-z][a-z\d+.-]+:/i.test(s)) return null; // a scheme; one letter is a drive
  s = s.replace(/[?#].*$/, "");
  try {
    s = decodeURIComponent(s);
  } catch {
    // Not encoded: the name has a % of its own.
  }
  if (!s) return null;
  if (/^[\\/]{2}/.test(s)) return []; // a network share, however it was written: never looked up
  // `/logo.png` means the site's root on the web, and that's the project here.
  return s.startsWith("/") ? [s.slice(1), s] : [s];
}

type Read = { url: string; bytes: number } | { why: "missing" | "big" | "kind" };

async function readPicture(path: string): Promise<Read> {
  const file = await open(path, "r").catch(() => null);
  if (!file) return { why: "missing" };
  try {
    const { size } = await file.stat();
    if (size > VISUAL_LIMITS.pageImageBytes) return { why: "big" };
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await file.read(bytes, 0, size, 0);
    const read = bytes.subarray(0, bytesRead);
    const mime = sniffImage(read)?.mime ?? (isSvg(read) ? "image/svg+xml" : null);
    if (!mime) return { why: "kind" };
    return { url: `data:${mime};base64,${read.toString("base64")}`, bytes: bytesRead };
  } finally {
    await file.close();
  }
}

/** The file is an SVG document: its first element is `<svg>`. */
const isSvg = (b: Buffer) =>
  /^\ufeff?\s*(?:<\?xml[^>]*\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>[]*(?:\[[^\]]*\])?[^>]*>\s*)*<svg[\s>]/i.test(
    b.subarray(0, 8_192).toString("utf8"),
  );

export async function embedImages(html: string, locate: Locate): Promise<Embedded> {
  /** Every address in the page that names a file. */
  const wanted = new Map<string, string[]>();
  walk(html, (raw) => {
    const paths = pathsOf(raw);
    if (paths && wanted.size < LOOKUPS) wanted.set(raw, paths);
    return null;
  });
  if (wanted.size === 0) return { html, notes: [] };

  const found = new Map((await locate([...wanted.values()].flat())).map((f) => [f.path, f]));
  const pictures = new Map<string, string>();
  const left: Record<"missing" | "big" | "kind" | "full", string[]> = {
    missing: [],
    big: [],
    kind: [],
    full: [],
  };
  const byFile = new Map<string, Read>();
  let total = 0;
  let count = 0;
  for (const [raw, paths] of wanted) {
    const file = paths.map((p) => found.get(p)).find((f) => f && !f.dir);
    if (!file) {
      left.missing.push(raw);
      continue;
    }
    if (count >= VISUAL_LIMITS.pageImages) {
      left.full.push(raw);
      continue;
    }
    const read = byFile.get(file.fullPath) ?? (await readPicture(file.fullPath));
    byFile.set(file.fullPath, read);
    if ("why" in read) left[read.why].push(raw);
    // Named twice, it's in the page twice.
    else if (total + read.bytes > VISUAL_LIMITS.pageImagesBytes) left.full.push(raw);
    else {
      total += read.bytes;
      count++;
      pictures.set(raw, read.url);
    }
  }
  const used = new Set<string>();
  const out = walk(html, (raw, where) => {
    const url = pictures.get(raw);
    if (url) return url;
    if (!wanted.has(raw) || where === "script") return null;
    used.add(raw);
    return undefined;
  });
  // A script's strings aren't always addresses, so what isn't found there isn't a gap to report.
  const told = (list: string[]) => list.filter((raw) => used.has(raw));
  const MB = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
  const say: [string[], string][] = [
    [told(left.missing), "Not in the page, as no such file is in your working folder or project"],
    [told(left.big), `Not in the page, as each picture can be ${MB(VISUAL_LIMITS.pageImageBytes)}`],
    [told(left.kind), "Not in the page, as it isn't a PNG, JPEG, GIF, WebP or SVG picture"],
    [
      told(left.full),
      `Not in the page, as it can hold ${VISUAL_LIMITS.pageImages} pictures and ${MB(VISUAL_LIMITS.pageImagesBytes)} of them`,
    ],
  ];
  const notes = say.flatMap(([list, why]) =>
    list.length ? [`${why}: ${list.slice(0, 8).join(", ")}. The user sees a gap.`] : [],
  );
  return { html: out, notes };
}

type Where = "img" | "image" | "css" | "script";
/** A picture's new address; undefined for a gap; null to leave it as it is. */
type Swap = (raw: string, where: Where) => string | undefined | null;

/**
 * Goes through every picture address in the page and puts in what `swap` says. One pass, tag by tag, so
 * a page made to be slow to read isn't. Text and comments stay as they are.
 */
function walk(html: string, swap: Swap): string {
  const lower = html.toLowerCase();
  const until = (what: string, from: number) => {
    const at = lower.indexOf(what, from);
    return at < 0 ? html.length : at;
  };
  let out = "";
  let at = 0;
  while (at < html.length) {
    const open = until("<", at);
    out += html.slice(at, open);
    if (lower.startsWith("<!--", open)) {
      at = Math.min(html.length, until("-->", open + 4) + 3);
      out += html.slice(open, at);
      continue;
    }
    const name = /^<([a-z][a-z\d:-]*)/.exec(lower.slice(open, open + 32))?.[1];
    if (!name) {
      out += html.slice(open, open + 1);
      at = open + 1;
      continue;
    }
    at = tagEnd(html, open);
    out += inTag(name, html.slice(open, at), swap);
    if (name !== "script" && name !== "style") continue;
    const end = until(`</${name}`, at);
    const inside = html.slice(at, end);
    out += name === "script" ? inScript(inside, swap) : inCss(inside, swap);
    at = end;
  }
  return out;
}

/** Just past the `>` that ends the tag at `from`; one in a quoted value doesn't. */
function tagEnd(html: string, from: number): number {
  let quote = "";
  let last = "";
  for (let i = from; i < html.length; i++) {
    const c = html[i] as string;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === ">") return i + 1;
    else if ((c === '"' || c === "'") && last === "=") quote = c;
    if (!/\s/.test(c)) last = c;
  }
  return html.length;
}

const inCss = (css: string, swap: Swap) =>
  css.replace(CSS_URL, (all, a?: string, b?: string, c?: string) => {
    const to = swap(a ?? b ?? c ?? "", "css");
    // Without quotes: it may be inside a style attribute, and base64 needs none.
    return to === undefined ? "none" : to === null ? all : `url(${to})`;
  });

function inTag(name: string, raw: string, swap: Swap): string {
  const tag = /\burl\(/i.test(raw) ? inCss(raw, swap) : raw;
  if (name === "img") {
    const src = attribute(tag, "src");
    const to = src && swap(src.value, "img");
    if (!src || to === null) return tag;
    if (to === undefined) return gap(src.value, attribute(tag, "alt")?.value);
    const set = attribute(tag, "srcset"); // it would win over src, and nothing in it can load
    return (set ? tag.replace(set.all, "") : tag).replace(src.all, () => `${src.before}"${to}"`);
  }
  if (name === "image") {
    const href = attribute(tag, "href") ?? attribute(tag, "xlink:href");
    const to = href && swap(href.value, "image");
    return href && to ? tag.replace(href.all, () => `${href.before}"${to}"`) : tag;
  }
  return tag;
}

/** Markup in a script's strings: only the address changes, and whatever quotes are around it stay. */
const inScript = (script: string, swap: Swap) =>
  script.replace(
    /(<img\b[^>]{0,2000}?\ssrc\s*=\s*\\?["'])([^"'\\]+)/gi,
    (all, before: string, raw) => {
      const to = swap(raw, "script");
      return to ? before + to : all;
    },
  );

/** What the user sees where a picture is missing (apps/web/src/visuals/base.ts styles it). */
function gap(raw: string, alt: string | undefined): string {
  const name = decoded(raw).split(/[\\/]/).at(-1) || "picture";
  const label = alt ? decoded(alt) : name;
  return `<span class="mythra-missing" title="${escaped(name)}">Missing picture: ${escaped(label)}</span>`;
}
