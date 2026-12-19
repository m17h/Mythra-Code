// Provider quirk registry check (PLAN.md section 2, "Quirks").
//
// Quirks are defined in docs/providers/*.md, either as a heading that starts with the ID
//   ### CODEX-001 — Connection loss leaves every in-flight write in "delivery unknown"
//   - Status: active
// or as a table row whose first cell is the ID (status from a column headed "Status")
//   | CODEX-001 | Connection loss ... | active |
//
// Statuses (the first word counts, so "active (Isolated mode only)" is active, and a qualified
// word counts as its base, so "obsolete-with-sdk" is obsolete):
//   active      the behaviour is real; 2.x code must handle it
//   unverified  not yet confirmed on current versions
//   obsolete    no longer happens or no longer applies ("retired" means the same); never cite it
//   deferred    real, but the code doesn't use the feature it's about yet; citing it is allowed and
//               an enforced registry doesn't require a citation
// A missing or unknown status is a warning and counts as unverified.
//
// Code cites a quirk in a comment: `// quirk: CODEX-001` (several: `// quirk: CODEX-001, GIT-003`).
//
// Fails when an ID is defined twice, a citation names an unknown or obsolete quirk, or an active
// quirk in an *enforced* registry has no citation. A registry is enforced once it contains the line
//   Citations: enforced
// which the plan item that lands that provider's adapter adds (before it, no code can cite anything).
// Passes trivially while docs/providers has no files. This file and its test are skipped when
// collecting citations, because their examples aren't citations.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listRepoFiles, NON_SOURCE_DIRS, SOURCE_EXT } from "./lib/files.mjs";
import { isMain, repoRoot } from "./lib/proc.mjs";

const ID = "[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-\\d{2,4}";
const HEADING_DEF = new RegExp(`^#{1,6}\\s+[\`*[]*(${ID})\\b`);
const TABLE_ROW_DEF = new RegExp(`^\\|\\s*[\`*[]*(${ID})\\b[^|]*\\|`);
const STATUS_LINE = /^[\s>*-]*\**status\**\s*:\s*\**\s*`?([a-z-]+)/i;
const ENFORCED = /^[\s>*-]*\**citations\**\s*:\s*\**\s*enforced\b/im;
const CITATION = new RegExp(`(?://|/\\*|\\*|#)\\s*quirk:\\s*(${ID}(?:\\s*,\\s*${ID})*)`, "g");
const STATUS_ALIASES = {
  active: "active",
  unverified: "unverified",
  obsolete: "obsolete",
  retired: "obsolete",
  deferred: "deferred",
};
const SELF = /^scripts\/check-quirks(?:\.test)?\.mjs$/;

function splitRow(line) {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
}

/**
 * @typedef {{ file: string, line: number, status: string, enforced: boolean }} Quirk
 * @param {{ file: string, text: string }[]} docs
 * @returns {{ quirks: Map<string, Quirk>, errors: string[], warnings: string[] }}
 */
export function parseQuirkDocs(docs) {
  const quirks = new Map();
  const raw = new Map(); // id -> status word as written, or null
  const errors = [];
  const warnings = [];

  for (const { file, text } of docs) {
    const enforced = ENFORCED.test(text);
    const define = (id, line, status) => {
      const prev = quirks.get(id);
      if (prev) {
        errors.push(`${id} is defined twice: ${prev.file}:${prev.line} and ${file}:${line}`);
        return null;
      }
      const entry = { file, line, status: "unverified", enforced };
      quirks.set(id, entry);
      raw.set(id, status);
      return id;
    };

    let current = null; // { id, level } of the quirk heading we're inside
    let statusCol = -1; // "Status" column of the table we're inside
    text.split(/\r?\n/).forEach((lineText, i) => {
      const lineNo = i + 1;
      const heading = lineText.match(/^(#{1,6})\s/);
      if (heading) {
        const level = heading[1].length;
        const def = lineText.match(HEADING_DEF);
        if (def) current = { id: define(def[1], lineNo, null), level };
        else if (current && level <= current.level) current = null; // section ended
        return;
      }
      if (current?.id && raw.get(current.id) === null) {
        const status = lineText.match(STATUS_LINE);
        if (status) raw.set(current.id, status[1]);
      }
      if (!lineText.trimStart().startsWith("|")) {
        statusCol = -1;
        return;
      }
      const cells = splitRow(lineText);
      const headerIdx = cells.findIndex((c) => /^\**status\**$/i.test(c));
      if (headerIdx >= 0) statusCol = headerIdx;
      const def = lineText.trimStart().match(TABLE_ROW_DEF);
      if (def) {
        const cell = statusCol >= 0 ? (cells[statusCol] ?? "") : "";
        define(def[1], lineNo, cell.replace(/[`*]/g, "").trim().split(/\s/)[0] || null);
      }
    });
  }

  for (const [id, q] of quirks) {
    const written = raw.get(id);
    const word = written?.toLowerCase() ?? "";
    // A qualified status such as "obsolete-with-sdk" counts as its base word.
    const status = STATUS_ALIASES[word] ?? STATUS_ALIASES[word.split("-")[0]];
    if (status) q.status = status;
    else {
      warnings.push(
        `${id} (${q.file}:${q.line}) has ${written ? `status "${written}"` : "no status"}; ` +
          "use active, unverified, deferred or obsolete",
      );
    }
  }
  return { quirks, errors, warnings };
}

/** @returns {{ id: string, file: string, line: number }[]} */
export function findCitations(file, text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const m of line.matchAll(CITATION)) {
      for (const id of m[1].split(",")) out.push({ id: id.trim(), file, line: i + 1 });
    }
  });
  return out;
}

/** @param {Map<string, Quirk>} quirks */
export function evaluate(quirks, citations) {
  const errors = [];
  const cited = new Set();
  for (const c of citations) {
    const q = quirks.get(c.id);
    if (!q) errors.push(`${c.file}:${c.line} cites ${c.id}, which no docs/providers/*.md defines`);
    else if (q.status === "obsolete")
      errors.push(`${c.file}:${c.line} cites obsolete quirk ${c.id}`);
    cited.add(c.id);
  }
  for (const [id, q] of quirks) {
    if (q.status === "active" && q.enforced && !cited.has(id)) {
      errors.push(`${id} (${q.file}:${q.line}) is active but no code cites it (// quirk: ${id})`);
    }
  }
  return errors;
}

function main() {
  const dir = join(repoRoot, "docs", "providers");
  const docs = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".md"))
        .map((f) => ({ file: `docs/providers/${f}`, text: readFileSync(join(dir, f), "utf8") }))
    : [];
  const { quirks, errors, warnings } = parseQuirkDocs(docs);
  const citations = listRepoFiles()
    .filter((p) => SOURCE_EXT.test(p) && !NON_SOURCE_DIRS.test(p) && !SELF.test(p))
    .filter((p) => existsSync(join(repoRoot, p)))
    .flatMap((p) => findCitations(p, readFileSync(join(repoRoot, p), "utf8")));
  errors.push(...evaluate(quirks, citations));
  for (const w of warnings) console.warn(`warn  ${w}`);
  for (const e of errors) console.error(`error ${e}`);
  const all = [...quirks.values()];
  const active = all.filter((q) => q.status === "active");
  const enforcedDocs = new Set(all.filter((q) => q.enforced).map((q) => q.file)).size;
  console.log(
    `quirks: ${quirks.size} defined in ${docs.length} registries (${enforcedDocs} enforced), ` +
      `${active.length} active, ${citations.length} citations, ${errors.length} errors`,
  );
  process.exitCode = errors.length ? 1 : 0;
}

if (isMain(import.meta.url)) main();
