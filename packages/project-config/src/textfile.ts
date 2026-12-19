// Safe reads and writes of small UTF-8 text files the user also edits by hand.
// - The revision is the sha256 of the bytes on disk; a write names the revision it was based on and
//   is refused if the file changed since (or appeared, or vanished).
// - Callers see text with LF line endings and no BOM; a write puts back the file's own line endings
//   and BOM, so an edit never rewrites every line of a CRLF file.
// - Writes go to a temp file in the same folder and are renamed over the target, so a crash leaves
//   either the old file or the new one. A link is written through to its target.
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const TEXT_FILE_CAP = 1024 * 1024;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export type Eol = "lf" | "crlf";

export interface TextFile {
  path: string;
  exists: boolean;
  /** LF line endings, no BOM. Empty when missing or not editable. */
  text: string;
  /** sha256 of the bytes on disk; null when the file doesn't exist. */
  revision: string | null;
  bytes: number;
  eol: Eol;
  /** The file mixes LF and CRLF; a write uses `eol` (the majority) throughout. */
  mixedEol: boolean;
  bom: boolean;
  /** False when the file is too big, not UTF-8 text, or unreadable; `reason` says which. */
  editable: boolean;
  reason?: "tooLarge" | "unsupportedEncoding" | "unreadable";
}

export type WriteResult =
  | { status: "written"; revision: string; path: string }
  | { status: "conflict"; current: TextFile }
  | { status: "refused"; reason: string };

export function revisionOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function detectEol(text: string): { eol: Eol; mixed: boolean } {
  const crlf = text.match(/\r\n/g)?.length ?? 0;
  const lf = (text.match(/\n/g)?.length ?? 0) - crlf;
  return { eol: crlf > lf ? "crlf" : "lf", mixed: crlf > 0 && lf > 0 };
}

function missing(path: string, eol: Eol = "lf"): TextFile {
  const base = { path, exists: false, text: "", revision: null, bytes: 0, eol };
  return { ...base, mixedEol: false, bom: false, editable: true };
}

export function decodeText(path: string, buf: Buffer): TextFile {
  const base = { path, exists: true, revision: revisionOf(buf), bytes: buf.length };
  const bom = buf.subarray(0, 3).equals(UTF8_BOM);
  const body = bom ? buf.subarray(3) : buf;
  const utf16 =
    buf.length >= 2 &&
    ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff));
  let raw: string | null = null;
  if (!utf16) {
    try {
      raw = new TextDecoder("utf-8", { fatal: true }).decode(body);
    } catch {
      raw = null;
    }
  }
  if (raw === null || raw.includes("\0")) {
    const r = { ...base, text: "", eol: "lf" as const, mixedEol: false, bom };
    return { ...r, editable: false, reason: "unsupportedEncoding" };
  }
  const { eol, mixed } = detectEol(raw);
  const text = raw.replace(/\r\n/g, "\n");
  return { ...base, text, eol, mixedEol: mixed, bom, editable: true };
}

/** The bytes to write for `text` (any line endings) in the given style. */
export function encodeText(text: string, style: { eol: Eol; bom: boolean }): Buffer {
  const lf = text.replace(/\r\n/g, "\n");
  const body = Buffer.from(style.eol === "crlf" ? lf.replace(/\n/g, "\r\n") : lf, "utf8");
  return style.bom ? Buffer.concat([UTF8_BOM, body]) : body;
}

/** Follows links so a write replaces the target, not the link. Missing files resolve as given. */
async function resolveTarget(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

export async function readTextFile(path: string): Promise<TextFile> {
  const target = await resolveTarget(path);
  let size: number;
  try {
    size = (await stat(target)).size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return missing(path);
    return { ...missing(path), exists: true, editable: false, reason: "unreadable" };
  }
  if (size > TEXT_FILE_CAP) {
    const r = { ...missing(path), exists: true, bytes: size, editable: false };
    return { ...r, revision: revisionOf(await readFile(target)), reason: "tooLarge" };
  }
  try {
    return { ...decodeText(target, await readFile(target)), path };
  } catch {
    return { ...missing(path), exists: true, editable: false, reason: "unreadable" };
  }
}

// Windows refuses a rename over a file another process has open for a moment (editors, indexers,
// antivirus). The rename is idempotent, so a short bounded retry is safe.
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 4 || !(code === "EPERM" || code === "EACCES" || code === "EBUSY")) throw e;
      await new Promise((r) => setTimeout(r, 25 * 2 ** attempt));
    }
  }
}

export interface WriteOptions {
  /** Style for a file that doesn't exist yet. Default LF, no BOM. */
  newFileStyle?: { eol: Eol; bom: boolean };
}

/**
 * Writes `text` if the file still has `expectedRevision` (null: the file must not exist).
 * The check runs again just before the rename, which leaves only a millisecond-sized window; there
 * is no portable file lock that editors honour.
 */
export async function writeTextFile(
  path: string,
  text: string,
  expectedRevision: string | null,
  opts: WriteOptions = {},
): Promise<WriteResult> {
  const before = await readTextFile(path);
  if (before.revision !== expectedRevision) return { status: "conflict", current: before };
  if (before.exists && !before.editable) {
    return { status: "refused", reason: `not editable (${before.reason ?? "unknown"})` };
  }
  const style = before.exists ? before : (opts.newFileStyle ?? { eol: "lf" as const, bom: false });
  const bytes = encodeText(text, style);
  if (Buffer.byteLength(bytes) > TEXT_FILE_CAP) return { status: "refused", reason: "too large" };
  const target = await resolveTarget(path);
  await mkdir(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const handle = await open(tmp, "wx");
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (before.exists) {
      const mode = (await stat(target).catch(() => null))?.mode;
      if (mode !== undefined) await chmod(tmp, mode & 0o777).catch(() => {});
    }
    const again = await readTextFile(path);
    if (again.revision !== expectedRevision) {
      await rm(tmp, { force: true });
      return { status: "conflict", current: again };
    }
    await renameWithRetry(tmp, target);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  return { status: "written", revision: revisionOf(bytes), path };
}
