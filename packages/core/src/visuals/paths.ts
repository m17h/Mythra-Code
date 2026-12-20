// Which files an agent may show by path (decisions/0007): only a regular file whose real path, with
// every symlink and junction resolved, lies inside one of the allowed roots (the thread's checkout,
// the engine's attachment store). Roots are resolved the same way, so a checkout reached through a
// junction still matches, and a link inside the checkout that points out of it never does.
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

export type PathCheck =
  | { ok: true; real: string; size: number }
  | { ok: false; reason: "missing" | "outside" | "notFile" | "tooLarge"; message: string };

/** True when `target` is `root` itself or below it. Both must already be real paths. */
export function isInside(root: string, target: string): boolean {
  // path.relative compares case-insensitively on Windows.
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function real(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
    return null;
  }
}

/**
 * Resolves `requested` (relative paths against `base`) and checks it against `roots`. Callers read
 * the returned real path, never the requested one.
 */
export async function checkReadablePath(
  requested: string,
  o: { base: string; roots: readonly string[]; maxBytes: number },
): Promise<PathCheck> {
  const target = await real(isAbsolute(requested) ? requested : resolve(o.base, requested));
  if (!target) return { ok: false, reason: "missing", message: `No file at ${requested}.` };
  const roots = (await Promise.all(o.roots.filter((r) => r !== "").map(real))).filter(
    (r): r is string => r !== null,
  );
  if (!roots.some((r) => isInside(r, target))) {
    return {
      ok: false,
      reason: "outside",
      message: `${requested} is outside your working folder. Only files inside it can be shown.`,
    };
  }
  const st = await stat(target).catch(() => null);
  if (!st?.isFile()) return { ok: false, reason: "notFile", message: `${requested} isn't a file.` };
  if (st.size > o.maxBytes) {
    return {
      ok: false,
      reason: "tooLarge",
      message: `${requested} is ${st.size} bytes; the limit is ${o.maxBytes}.`,
    };
  }
  return { ok: true, real: target, size: st.size };
}
