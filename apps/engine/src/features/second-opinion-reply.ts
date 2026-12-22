// Reading what a second opinion answered (lifecycle.md §9.6, PLAN.md M4.7). The brief asks for one JSON
// object, but a model may wrap it in prose or a code fence, stop halfway, or answer something else.
// Every finding that can be read becomes one, and whatever can't is handed back word for word, so
// nothing the reviewer wrote is lost.
import { engine } from "@mythra/core";
import { FINDING_BODY_MAX, type Finding } from "@mythra/protocol";

/** Its place as the reviewer gave it: line 0 for the whole file, and an empty `path` too for none. */
export type ReadFinding = Pick<
  Finding,
  "path" | "startLine" | "endLine" | "side" | "severity" | "body"
>;

export interface ReadReply {
  /** What it says about the changes as a whole. */
  summary: string | null;
  findings: ReadFinding[];
  /** What couldn't be read as findings: the whole answer, or the entries that made no sense. */
  raw: string | null;
}

const MAX_FINDINGS = 100;
/** Leaves room for its place, which goes in front of a finding that can't be pinned there. */
const MAX_BODY = FINDING_BODY_MAX - 500;
const MAX_TEXT = 50_000;

/** The list's key. A quote after a backslash is inside a string, so it's text and not the list. */
const LIST = /(?<!\\)"findings"\s*:\s*\[/g;

const SEVERITY = new Map<string, Finding["severity"]>([
  ["blocker", "blocker"],
  ["shouldfix", "shouldFix"],
  ["note", "note"],
]);

/**
 * `messages` are the reviewer's own, in order; the last one with a list is the answer, and the ones
 * before it were it thinking aloud. `folder` is the throwaway copy it worked in, whose path means
 * nothing to the user and is taken out.
 */
export function readReply(messages: readonly string[], folder: string): ReadReply {
  const hide = without(folder);
  const said = messages.map((m) => m.trim()).filter((m) => m !== "");
  const text = said.findLast((m) => m.search(LIST) >= 0);
  const key = text === undefined ? undefined : [...text.matchAll(LIST)].at(-1);
  if (text === undefined || !key) {
    return { summary: null, findings: [], raw: kept(hide(said.join("\n\n"))) };
  }
  const list = readList(text, key.index + key[0].length);
  const end = closes(text, list.end);
  const opens = text.search(/\{\s*"/);
  const start = opens >= 0 && opens < key.index ? opens : key.index;

  const findings: ReadFinding[] = [];
  const unread: string[] = [];
  for (const entry of list.entries.map((e) => e.trim())) {
    const f = findings.length < MAX_FINDINGS ? readFinding(entry, hide) : null;
    if (f) findings.push({ ...f, body: engine.clip(f.body, MAX_BODY) });
    // What's left of a list that was never closed can be the fence around it.
    if ((!f || f.body.length > MAX_BODY) && !/^`+$/.test(entry)) unread.push(entry);
  }
  const summary = [
    prose(text.slice(0, start)),
    textOf("summary", text.slice(start, key.index)) ?? textOf("summary", text.slice(list.end, end)),
    prose(text.slice(end)),
  ];
  return {
    summary: kept(hide(join(summary))),
    findings,
    raw: kept(hide(join(unread))),
  };
}

const join = (parts: readonly (string | null)[]) => parts.filter((p) => p).join("\n\n");
const kept = (text: string) => (text.trim() === "" ? null : engine.clip(text.trim(), MAX_TEXT));
/** Text around the JSON, without the code fence it may have come in. */
const prose = (text: string) => text.replace(/```\w*/g, "").trim();

/**
 * The entries of the JSON array that starts at `from`, each as it was written, and where it ends. A
 * reply that stops halfway leaves its last entry cut, which is then an entry that can't be read.
 */
function readList(text: string, from: number): { entries: string[]; end: number } {
  const entries: string[] = [];
  let start = -1;
  const take = (end: number) => {
    if (start >= 0) entries.push(text.slice(start, end));
    start = -1;
  };
  let end = text.length;
  walk(text, from, (c, i, depth) => {
    if (c === "]" || c === "}") {
      if (depth < 0) {
        take(i);
        end = i + 1;
        return true;
      }
      if (depth === 0) take(i + 1);
    } else if (c === "," && depth === 0) take(i);
    else if (start < 0 && c.trim() !== "") start = i;
    return false;
  });
  take(text.length);
  return { entries, end };
}

/** Where the object that `from` is inside of ends. */
function closes(text: string, from: number): number {
  let end = text.length;
  walk(text, from, (c, i, depth) => {
    if (depth >= 0 || (c !== "}" && c !== "]")) return false;
    end = i + 1;
    return true;
  });
  return end;
}

/**
 * Visits what's outside strings, with how many brackets are open since `from` (a closing one counts
 * as closed already), until `at` says stop.
 */
function walk(text: string, from: number, at: (c: string, i: number, depth: number) => boolean) {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text.charAt(i);
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === "}" || c === "]") depth--;
    if (at(c, i, depth)) return;
    if (c === "{" || c === "[") depth++;
    if (c === '"') quoted = true;
  }
}

/** Null when it isn't a finding: no text, or a severity that isn't one of the three. */
function readFinding(entry: string, hide: (text: string) => string): ReadFinding | null {
  const o = parse(entry);
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const v = o as Record<string, unknown>;
  const severity = SEVERITY.get(
    String(v.severity)
      .toLowerCase()
      .replace(/[^a-z]/g, ""),
  );
  const body = typeof v.body === "string" ? hide(v.body).trim() : "";
  if (!severity || body === "") return null;
  const path = typeof v.path === "string" ? repoPath(hide(v.path)) : "";
  const startLine = path === "" ? 0 : line(v.startLine ?? v.line);
  return {
    path,
    startLine,
    endLine: startLine === 0 ? 0 : Math.max(startLine, line(v.endLine)),
    side: String(v.side).toLowerCase() === "old" ? "old" : "new",
    severity,
    body,
  };
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function line(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/** As Git spells it: from the repository's root, with forward slashes. */
function repoPath(path: string): string {
  return path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(\.?\/)+/, "");
}

/** The string under a key of a piece of a JSON object. */
function textOf(key: string, json: string): string | null {
  const found = new RegExp(`(?<!\\\\)"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(json);
  const value = found?.[1] ? parse(found[1]) : null;
  return typeof value === "string" ? value.trim() : null;
}

/** Takes a folder's path out of a text, however its separators are written there. */
function without(folder: string): (text: string) => string {
  const names = folder.split(/[\\/]+/).filter((n) => n !== "");
  if (names.length === 0) return (text) => text;
  const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const root = /^[\\/]/.test(folder) ? "[\\\\/]+" : "";
  const flags = process.platform === "win32" ? "gi" : "g";
  const all = new RegExp(`${root}${escaped.join("[\\\\/]+")}[\\\\/]*`, flags);
  return (text) => text.replace(all, "");
}
