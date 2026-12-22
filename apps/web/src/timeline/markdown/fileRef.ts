// What in a reply reads like a file: `src/app.ts:42` as code, a Markdown link to a local path, or an
// absolute path in the text. This only decides what's worth asking the engine about; a path becomes
// a link when the engine finds it (FileLinks.tsx). The position is dropped: the link shows the file
// in its folder.
const POSITION =
  /(?::\d+(?:[:-]\d+){0,3}|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|\(\d+(?:,\s?\d+)?(?:-\d+)?\))$/;
/** URLs, network paths, home and package names, flags, globs, and what no path holds. */
const NEVER =
  /^(?:[a-z][a-z\d+.-]+:|[\\/]{2}|[~@#$-])|["<>|*?\p{Cc}]|^[.\\/]*$|^v?\d+(?:\.\d+)*$/iu;
/** A word alone in code is a name, not a file, unless it has an extension or is a known one. */
const LOOKS_LIKE_ONE = /[\\/]|\.[\w-]+$|^(?:\w*file|LICENSE)$/;
const LONGEST = 1_024;

function clean(raw: string): string | null {
  const path = raw.trim().replace(POSITION, "");
  return path.length > LONGEST || NEVER.test(path) ? null : path;
}

/** The path in a code span, or null when it isn't one. */
export function codePath(text: string): string | null {
  const path = clean(text);
  return path && LOOKS_LIKE_ONE.test(path) ? path : null;
}

/** The path a Markdown link leads to, or null when it leads somewhere else. */
export function linkPath(target: string): string | null {
  let path = target;
  try {
    path = decodeURI(target);
  } catch {
    // A lone % is part of the name.
  }
  // file:///C:/a and /C:/a are C:/a; file:///a is /a.
  return clean(path.replace(/^file:\/\/(?=\/)/i, "").replace(/^\/(?=[A-Za-z]:[\\/])/, ""));
}

/** An absolute path at the start of `text`, position included, as far as it goes without a space. */
export function barePath(text: string): string | null {
  const m = /^(?:[A-Za-z]:[\\/]|\/[^\s/"'`<>|*?]+\/)[^\s"'`<>|*?]+/.exec(text);
  return m && !/^[A-Za-z]:[\\/]{2}/.test(m[0]) ? m[0] : null;
}
