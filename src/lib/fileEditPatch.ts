import type { Activity, ActivityToolEvidence } from "../types";

/**
 * Real diffs for file steps in the transcript (P12). A provider's edit is
 * turned into unified diff text that `DiffText` already renders: Claude's
 * Edit/MultiEdit replacements become line diffs, Write becomes an all-added
 * file, and Codex patches are used as they came. There is no surrounding file
 * text, so hunks start at line 1 and are labelled with the edit's first line.
 */
export interface FilePatch {
  path: string;
  /** Unified diff text: one or more `@@` hunks, no file header. */
  diff: string;
  added: number;
  removed: number;
  /** The whole file is new (Write, or a Codex add). */
  created: boolean;
  /** Evidence was cut to keep the transcript small. */
  truncated: boolean;
}

const CONTEXT = 3;
/** Above this many cells the LCS table is skipped for a plain replace. */
const MAX_LCS_CELLS = 250_000;

type Op = { kind: " " | "-" | "+"; text: string };

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Line diff by longest common subsequence, with shared ends trimmed first. */
function lineOps(before: string[], after: string[]): Op[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head
    && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const middle: Op[] = [];
  if (a.length * b.length > MAX_LCS_CELLS) {
    for (const line of a) middle.push({ kind: "-", text: line });
    for (const line of b) middle.push({ kind: "+", text: line });
  } else {
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { middle.push({ kind: " ", text: a[i] }); i += 1; j += 1; }
      // Removals come before additions, as in git's own diffs.
      else if (i < a.length && (j >= b.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) { middle.push({ kind: "-", text: a[i] }); i += 1; }
      else { middle.push({ kind: "+", text: b[j] }); j += 1; }
    }
  }
  return [
    ...before.slice(0, head).map((text) => ({ kind: " " as const, text })),
    ...middle,
    ...before.slice(before.length - tail).map((text) => ({ kind: " " as const, text })),
  ];
}

/** Hunks with `CONTEXT` lines around each change; unchanged runs between them fold away. */
function hunksFor(ops: Op[], label: string, startOld = 1, startNew = 1): string[] {
  const changed = ops.map((op) => op.kind !== " ");
  const keep = ops.map((_, index) => {
    for (let offset = -CONTEXT; offset <= CONTEXT; offset += 1) if (changed[index + offset]) return true;
    return false;
  });
  const hunks: string[] = [];
  let oldLine = startOld;
  let newLine = startNew;
  let index = 0;
  while (index < ops.length) {
    if (!keep[index]) {
      if (ops[index].kind !== "+") oldLine += 1;
      if (ops[index].kind !== "-") newLine += 1;
      index += 1;
      continue;
    }
    const lines: string[] = [];
    const oldStart = oldLine;
    const newStart = newLine;
    let oldCount = 0;
    let newCount = 0;
    while (index < ops.length && keep[index]) {
      const op = ops[index];
      lines.push(`${op.kind}${op.text}`);
      if (op.kind !== "+") { oldCount += 1; oldLine += 1; }
      if (op.kind !== "-") { newCount += 1; newLine += 1; }
      index += 1;
    }
    hunks.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${label ? ` ${label}` : ""}`, ...lines);
  }
  return hunks;
}

function firstLine(text: string): string {
  const line = text.split("\n").find((part) => part.trim())?.trim() ?? "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function countChanges(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

function editPatch(path: string, edits: Array<{ old: string; new: string }>, truncated: boolean): FilePatch | null {
  const lines: string[] = [];
  for (const edit of edits) {
    const ops = lineOps(splitLines(edit.old), splitLines(edit.new));
    if (!ops.some((op) => op.kind !== " ")) continue;
    lines.push(...hunksFor(ops, firstLine(edit.old)));
  }
  if (!lines.length) return null;
  const diff = lines.join("\n");
  return { path, diff, ...countChanges(diff), created: false, truncated };
}

function createdPatch(path: string, content: string, truncated: boolean): FilePatch {
  const lines = splitLines(content);
  const diff = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join("\n");
  return { path, diff, added: lines.length, removed: 0, created: true, truncated };
}

/** A Codex change's diff: unified hunks for an update, the bare content for
 * an add, or the old content for a delete. */
function codexPatch(path: string, diff: string, truncated: boolean, kind?: "delete"): FilePatch {
  const body = diff.replace(/^(?:diff --git|index |--- |\+\+\+ ).*\n/gm, "");
  if (/^@@ /m.test(body)) {
    const trimmed = body.slice(body.search(/^@@ /m)).replace(/\n$/, "");
    return { path, diff: trimmed, ...countChanges(trimmed), created: false, truncated };
  }
  if (kind === "delete") {
    const lines = splitLines(body);
    return { path, diff: [`@@ -1,${lines.length} +0,0 @@`, ...lines.map((line) => `-${line}`)].join("\n"), added: 0, removed: lines.length, created: false, truncated };
  }
  return createdPatch(path, body, truncated);
}

/** Older Claude rows kept the tool input as pretty-printed JSON in `detail`. */
function legacyEvidence(activity: Activity): ActivityToolEvidence | null {
  const detail = activity.detail?.trim();
  if (!detail?.startsWith("{")) return null;
  try {
    const input = JSON.parse(detail) as Record<string, unknown>;
    const path = typeof input.file_path === "string" ? input.file_path : typeof input.path === "string" ? input.path : activity.title;
    const str = (value: unknown) => typeof value === "string" ? value : "";
    if (typeof input.old_string === "string" || typeof input.new_string === "string") {
      return { name: "Edit", path, edits: [{ old: str(input.old_string), new: str(input.new_string) }] };
    }
    if (Array.isArray(input.edits)) {
      return { name: "MultiEdit", path, edits: input.edits.map((edit) => ({ old: str((edit as Record<string, unknown>)?.old_string), new: str((edit as Record<string, unknown>)?.new_string) })) };
    }
    if (typeof input.content === "string") return { name: "Write", path, content: input.content };
  } catch { /* not JSON: no evidence */ }
  return null;
}

/** The tool evidence of a file step, from its own record or its legacy JSON detail. */
export function fileEvidence(activity: Activity): ActivityToolEvidence | null {
  return activity.tool ?? (activity.kind === "file" ? legacyEvidence(activity) : null);
}

const patchCache = new WeakMap<Activity, FilePatch[] | null>();

/**
 * Every file a step changed, as diffs, or null when the step carries no
 * evidence (the caller then shows the raw input, pretty-printed). Cached per
 * activity object, which keeps its identity while unchanged.
 */
export function filePatches(activity: Activity): FilePatch[] | null {
  if (patchCache.has(activity)) return patchCache.get(activity)!;
  const evidence = fileEvidence(activity);
  let result: FilePatch[] | null = null;
  if (evidence) {
    const truncated = Boolean(evidence.truncated);
    const path = evidence.path || activity.title;
    if (evidence.patches?.length) result = evidence.patches.map((patch) => codexPatch(patch.path, patch.diff, truncated, patch.kind));
    else if (evidence.edits?.length) { const patch = editPatch(path, evidence.edits, truncated); result = patch ? [patch] : null; }
    else if (typeof evidence.content === "string") result = [createdPatch(path, evidence.content, truncated)];
  }
  patchCache.set(activity, result);
  return result;
}

/** Totals for a set of steps; files counted once by path. */
export function patchTotals(activities: readonly Activity[]): { files: number; added: number; removed: number; measured: boolean } {
  const paths = new Set<string>();
  let added = 0;
  let removed = 0;
  let measured = false;
  for (const activity of activities) {
    if (activity.kind !== "file" || ["failed", "error", "declined", "cancelled"].includes(activity.status ?? "")) continue;
    const patches = filePatches(activity);
    const listed = activity.itemCount !== undefined || /^\d+ file changes?$/.test(activity.title.trim());
    if (patches) {
      measured = true;
      for (const patch of patches) { paths.add(patch.path); added += patch.added; removed += patch.removed; }
    }
    // A change list may name files whose diff was not recorded; they still count.
    if (listed) {
      for (const line of (activity.detail ?? "").split("\n")) if (line.trim()) paths.add(line.trim());
    } else if (!patches && activity.title.trim()) paths.add(activity.title.trim());
  }
  return { files: paths.size, added, removed, measured };
}

/** Raw tool input, readable: pretty JSON with string newlines as real line breaks. */
export function readableToolInput(detail: string): string {
  const trimmed = detail.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return detail;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2).replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, "\"");
  } catch {
    return detail;
  }
}
