// Path comparison for Relay's folders and a project's instruction files (@mythra/project-config uses
// it too). Paths that weren't resolved on disk compare as the platform's default file system does:
// without case on Windows and macOS, with it on Linux.
import { isAbsolute, relative, resolve, sep } from "node:path";

function fold(s: string, platform: NodeJS.Platform): string {
  return platform === "win32" || platform === "darwin" ? s.toLowerCase() : s;
}

/** The same file or folder name. */
export function sameName(a: string, b: string, platform = process.platform): boolean {
  return fold(a, platform) === fold(b, platform);
}

export function samePath(a: string, b: string, platform = process.platform): boolean {
  return fold(resolve(a), platform) === fold(resolve(b), platform);
}

/** `child` is `parent` or inside it. */
export function isWithin(child: string, parent: string, platform = process.platform): boolean {
  const rel = relative(fold(resolve(parent), platform), fold(resolve(child), platform));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
