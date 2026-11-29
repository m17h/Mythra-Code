import { defaultUrlTransform, type UrlTransform } from "react-markdown";

/**
 * Where a Markdown image (`![alt](src "title")`) comes from.
 *
 * - `web`: an `https://` address, loaded by the webview (CSP `img-src https:`)
 *   once the person clicks Load image.
 * - `inline`: a `data:image/…` URI, shown as is.
 * - `file`: a file on the computer that ran the agent, given as an absolute
 *   path, a `file://` URL, a `~/` path, or a path relative to the thread's
 *   project (worktree) folder. Read by the `read_markdown_image` command.
 * - `unsupported`: anything else (plain `http:`, other schemes), with why.
 */
export type MarkdownImageSource =
  | { kind: "web"; url: string }
  | { kind: "inline"; url: string }
  | { kind: "file"; path: string; relative: boolean }
  | { kind: "unsupported"; reason: string };

const INLINE_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)[;,]/i;
const WINDOWS_ABSOLUTE = /^(?:[a-z]:[\\/]|\\\\)/i;
const SCHEME = /^[a-z][a-z\d+.-]*:/i;
/** `\\host\share`, `//host/share` and Windows device paths. Refused here and
 * natively: looking one up can make Windows sign in to that host. */
const NETWORK_PATH = /^[\\/]{2}/;
const NETWORK_REFUSED: MarkdownImageSource = { kind: "unsupported", reason: "Images on network or device paths are not shown." };

/** Markdown percent-encodes spaces and non-ASCII characters in destinations;
 * a file name is the decoded text. */
function decodePath(path: string): string {
  try { return decodeURIComponent(path); } catch { return path; }
}

function fileUrlPath(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "file:") return null;
    const path = decodePath(parsed.pathname);
    // file://server/share/a.png is a Windows UNC path.
    if (parsed.host && parsed.host !== "localhost") return `\\\\${parsed.host}${path.replace(/\//g, "\\")}`;
    // file:///C:/a.png is C:/a.png.
    return /^\/[a-z]:[\\/]/i.test(path) ? path.slice(1) : path;
  } catch {
    return null;
  }
}

export function classifyMarkdownImageSource(raw: string | undefined): MarkdownImageSource {
  const src = raw?.trim() ?? "";
  if (!src) return { kind: "unsupported", reason: "The image has no address." };
  if (/^https:\/\//i.test(src)) return { kind: "web", url: src };
  if (INLINE_IMAGE.test(src)) return { kind: "inline", url: src };
  if (/^file:/i.test(src)) {
    const path = fileUrlPath(src);
    if (!path) return { kind: "unsupported", reason: "The file address is not valid." };
    return NETWORK_PATH.test(path) ? NETWORK_REFUSED : { kind: "file", path, relative: false };
  }
  const path = decodePath(src);
  if (NETWORK_PATH.test(path)) return NETWORK_REFUSED;
  if (path.startsWith("/") || path === "~" || /^~[\\/]/.test(path) || WINDOWS_ABSOLUTE.test(path)) return { kind: "file", path, relative: false };
  if (/^http:\/\//i.test(src)) return { kind: "unsupported", reason: "Only secure (https) web images are shown." };
  if (SCHEME.test(src)) return { kind: "unsupported", reason: "This kind of image address can't be shown." };
  return { kind: "file", path, relative: true };
}

/**
 * Link destinations keep react-markdown's safe default. Image sources may
 * also be `data:image/…`, `file:` and Windows drive paths, which the default
 * would blank out; MarkdownImage decides what to do with each.
 */
export const markdownUrlTransform: UrlTransform = (url, key, node) => {
  if (key === "src" && node.tagName === "img") {
    const trimmed = url.trim();
    if (INLINE_IMAGE.test(trimmed) || /^file:/i.test(trimmed) || WINDOWS_ABSOLUTE.test(decodePath(trimmed))) return trimmed;
  }
  return defaultUrlTransform(url);
};

/** The image type from its first bytes, so the blob shows even when the file's
 * extension is wrong. The file was already checked natively to be an image. */
export function sniffImageMime(bytes: Uint8Array, path: string): string {
  const at = (offset: number, text: string) => [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  if (bytes[0] === 0x89 && at(1, "PNG")) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (at(0, "GIF8")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(4, "ftyp")) return "image/avif";
  if (at(0, "BM")) return "image/bmp";
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return "image/x-icon";
  if (/\.svg$/i.test(path)) return "image/svg+xml";
  return "application/octet-stream";
}

/** A short readable name for an image: its file name, or the web address's last part. */
export function imageDisplayName(source: MarkdownImageSource, raw: string): string {
  if (source.kind === "file") return source.path.split(/[\\/]/).filter(Boolean).pop() ?? source.path;
  if (source.kind === "web") {
    try {
      const url = new URL(source.url);
      return decodePath(url.pathname.split("/").filter(Boolean).pop() ?? "") || url.host;
    } catch { return raw; }
  }
  return "Image";
}
