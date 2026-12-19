// Path comparison that follows the platform's case rules. Unresolved paths compare
// case-insensitively on Windows and macOS (their default file systems ignore case).
import { isAbsolute, relative, resolve } from "node:path";

const CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";

export function sameName(a: string, b: string): boolean {
  return CASE_INSENSITIVE ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function norm(p: string): string {
  const r = resolve(p);
  return CASE_INSENSITIVE ? r.toLowerCase() : r;
}

export function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

/** `child` is `parent` or inside it. */
export function isWithin(child: string, parent: string): boolean {
  const rel = relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** `/`-separated path of `p` relative to `root`. */
export function relSlash(root: string, p: string): string {
  return relative(root, p).split(/[\\/]/).join("/");
}
