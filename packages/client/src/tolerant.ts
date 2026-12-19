// Tolerance for a newer engine (protocol NOTES.md "Strictness" gap, protocol.md conventions).
// The protocol schemas are strict about enum values, but additive changes (new enum members, new
// discriminator variants) don't bump N, so a client must not fail a whole snapshot over one value it
// doesn't know. We parse strictly; every issue that is only "value not in this enum" or "unknown
// discriminator" is replaced with the string `"unknown"` at that path and logged once. Any other
// issue is a real error. Unknown object fields are harmless and ignored.

/** What an enum or variant from a newer engine reads as. */
export const UNKNOWN = "unknown" as const;
export type Unknown = typeof UNKNOWN;

/**
 * `T` with every string or number literal union widened by `"unknown"`. Branded ids and plain
 * strings stay as they are. This is the type of everything the client store holds.
 */
export type Lenient<T> = T extends string
  ? IsLiteral<T> extends true
    ? T | Unknown
    : T
  : T extends number
    ? number extends T
      ? T
      : T | Unknown
    : T extends boolean | null | undefined
      ? T
      : T extends readonly (infer U)[]
        ? Lenient<U>[]
        : T extends object
          ? { [K in keyof T]: Lenient<T[K]> }
          : T;

// A branded id keeps a brand key after removing `keyof string`; a literal keeps nothing.
type IsLiteral<T extends string> = string extends T
  ? false
  : Record<never, never> extends Omit<T, keyof string>
    ? true
    : false;

/** Where tolerated values get reported. Each distinct (where, path, value) is logged once. */
export interface ClientLogger {
  warn(message: string, details?: unknown): void;
}

export class OnceLog {
  private readonly seen = new Set<string>();
  private readonly logger: ClientLogger;

  constructor(logger: ClientLogger) {
    this.logger = logger;
  }

  warnOnce(key: string, message: string, details?: unknown): void {
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.logger.warn(message, details);
  }
}

/** The part of a Zod issue this module reads. Zod 4's issue union, kept structural on purpose. */
interface IssueLike {
  code: string;
  path: PropertyKey[];
  message: string;
  values?: unknown[];
  note?: string;
  discriminator?: string;
  errors?: IssueLike[][];
}

/** Anything with Zod's `safeParse`. */
export interface SchemaLike {
  safeParse(
    input: unknown,
  ): { success: true; data: unknown } | { success: false; error: { issues: unknown[] } };
}

export type TolerantResult<T> =
  { ok: true; value: T; tolerated: number } | { ok: false; issues: unknown[] };

/**
 * Parses `input` with `schema`, tolerating unknown enum values and variants (see the file header).
 * `where` names the payload in logs ("snapshot thread", "upsert item").
 */
export function tolerantParse<T>(
  schema: SchemaLike,
  input: unknown,
  where: string,
  log: OnceLog,
): TolerantResult<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data as T, tolerated: 0 };
  const issues = parsed.error.issues as IssueLike[];
  const fixes: PropertyKey[][] = [];
  for (const issue of issues) {
    if (!collectFixes(issue, [], fixes)) return { ok: false, issues };
  }
  // The strict parse failed, so there's no parsed output: patch a copy of the input. The client
  // schemas have no transforms or defaults, so the input is the output plus ignored extra fields.
  const value = structuredClone(input);
  for (const path of fixes) {
    const original = getAt(value, path);
    setAt(value, path, UNKNOWN);
    const shape = path.map((p) => (typeof p === "number" ? "#" : String(p))).join(".");
    log.warnOnce(
      `${where}|${shape}|${String(original)}`,
      `mythra client: ${where}: unknown value ${JSON.stringify(original)} at ${shape}; shown as "unknown"`,
    );
  }
  return { ok: true, value: value as T, tolerated: fixes.length };
}

/** Adds the paths to patch for `issue`, or returns false when the issue isn't tolerable. */
function collectFixes(issue: IssueLike, prefix: PropertyKey[], out: PropertyKey[][]): boolean {
  const path = [...prefix, ...issue.path];
  if (issue.code === "invalid_value" && isEnumLike(issue.values)) {
    out.push(path);
    return true;
  }
  if (issue.code === "invalid_union" && issue.discriminator !== undefined) {
    // Zod points the path at the discriminator field itself.
    out.push(path);
    return true;
  }
  if (issue.code === "invalid_union" && issue.errors && issue.errors.length > 0) {
    // A plain union (e.g. DeskEntry.bucket): fine if one branch fails only on tolerable issues.
    let best: PropertyKey[][] | null = null;
    for (const branch of issue.errors) {
      const fixes: PropertyKey[][] = [];
      if (branch.every((i) => collectFixes(i, path, fixes))) {
        if (!best || fixes.length < best.length) best = fixes;
      }
    }
    if (!best) return false;
    out.push(...best);
    return true;
  }
  return false;
}

function isEnumLike(values: unknown[] | undefined): boolean {
  return (
    values !== undefined &&
    values.length > 0 &&
    values.every((v) => typeof v === "string" || typeof v === "number")
  );
}

function getAt(root: unknown, path: PropertyKey[]): unknown {
  let cur: unknown = root;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[key];
  }
  return cur;
}

function setAt(root: unknown, path: PropertyKey[], value: unknown): void {
  if (path.length === 0) return;
  const parent = getAt(root, path.slice(0, -1));
  if (parent === null || typeof parent !== "object") return;
  (parent as Record<PropertyKey, unknown>)[path[path.length - 1] as PropertyKey] = value;
}
