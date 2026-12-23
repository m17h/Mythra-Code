// Link detection for output the UI shows: command output in the timeline (M2.8), Run output and the
// terminal (M3.13). protocol.md §5.8 puts it here so every output view finds the same links. The
// scan is the engine's too (@mythra/protocol), but nothing is resolved here: a file link keeps the
// path as written, and `host.openInEditor` resolves it against the output's checkout. Input is
// visible text (escape sequences already removed).
import { FILE_EXTENSION, scanLinks, type TextLink } from "@mythra/protocol";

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
  const ext = FILE_EXTENSION.test(token);
  return explicit || (hasSep && (ext || hasLine)) || (ext && hasLine);
}

/** URLs and file paths in one piece of visible text, in order, never overlapping. */
export function detectTextLinks(text: string): TextLink[] {
  return scanLinks(text, {
    file: (token, hasLine) => (isFileToken(token, hasLine) ? token : null),
  });
}
