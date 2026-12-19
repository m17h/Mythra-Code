// File-size limits from PLAN.md section 6.
//   handwritten source: warn above 400 lines, fail above 600
//   tests:              fail above 900
//   entry points (150) and routes (250): advisory warnings only
// Generated files are exempt. Any other exception lives in scripts/size-exceptions.json with a reason.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listRepoFiles, NON_SOURCE_DIRS, SOURCE_EXT } from "./lib/files.mjs";
import { isMain, repoRoot } from "./lib/proc.mjs";

export const LIMITS = { warn: 400, fail: 600, testFail: 900, entry: 150, route: 250 };
const MIN_REASON_LENGTH = 15;

const TEST_FILE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:^|\/)(?:__tests__|tests)\//;
const GENERATED_PATH = /(?:^|\/)generated\/|\.(?:generated|gen)\.[a-z]+$/;
const GENERATED_HEADER = /@generated|auto-generated|do not edit/i;
const ENTRY_POINT =
  /^apps\/[^/]+\/src\/(?:main|index)\.tsx?$|^apps\/desktop\/src-tauri\/src\/main\.rs$/;
const ROUTE = /^apps\/web\/src\/routes\//;

export function countLines(text) {
  if (text.length === 0) return 0;
  const newlines = text.match(/\n/g)?.length ?? 0;
  return text.endsWith("\n") ? newlines : newlines + 1;
}

export function isGenerated(path, text) {
  if (GENERATED_PATH.test(path)) return true;
  return GENERATED_HEADER.test(text.split("\n", 5).join("\n"));
}

export const isTestFile = (path) => TEST_FILE.test(path);

/**
 * @param {{ path: string, lines: number, generated: boolean }[]} files
 * @param {Record<string, { maxLines: number, reason: string }>} exceptions
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function evaluate(files, exceptions = {}) {
  const errors = [];
  const warnings = [];
  const seen = new Set();

  for (const [path, ex] of Object.entries(exceptions)) {
    if (!Number.isInteger(ex?.maxLines) || ex.maxLines <= 0) {
      errors.push(`size-exceptions.json: ${path} needs a positive integer maxLines`);
    }
    if (typeof ex?.reason !== "string" || ex.reason.trim().length < MIN_REASON_LENGTH) {
      errors.push(
        `size-exceptions.json: ${path} needs a reason (at least ${MIN_REASON_LENGTH} chars)`,
      );
    }
  }

  for (const { path, lines, generated } of files) {
    if (generated) continue;
    const test = isTestFile(path);
    const ex = exceptions[path];
    if (ex) seen.add(path);
    const fail = ex?.maxLines ?? (test ? LIMITS.testFail : LIMITS.fail);

    if (lines > fail) {
      errors.push(
        ex
          ? `${path}: ${lines} lines, over its exception of ${ex.maxLines}`
          : `${path}: ${lines} lines, over the ${fail}-line limit for ${test ? "tests" : "source"}`,
      );
      continue;
    }
    if (ex && lines <= (test ? LIMITS.testFail : LIMITS.fail)) {
      warnings.push(`${path}: ${lines} lines, no longer needs its size exception; remove it`);
    }
    if (!test && !ex && lines > LIMITS.warn) {
      warnings.push(
        `${path}: ${lines} lines (warns above ${LIMITS.warn}, fails above ${LIMITS.fail})`,
      );
    }
    if (ENTRY_POINT.test(path) && lines > LIMITS.entry) {
      warnings.push(`${path}: entry point is ${lines} lines (advisory limit ${LIMITS.entry})`);
    }
    if (ROUTE.test(path) && !test && lines > LIMITS.route) {
      warnings.push(`${path}: route is ${lines} lines (advisory limit ${LIMITS.route})`);
    }
  }

  for (const path of Object.keys(exceptions)) {
    if (!seen.has(path))
      warnings.push(`size-exceptions.json: ${path} doesn't exist; remove the entry`);
  }
  return { errors, warnings };
}

export function loadExceptions(root = repoRoot) {
  const file = join(root, "scripts", "size-exceptions.json");
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf8")).exceptions ?? {};
}

function main() {
  const files = listRepoFiles()
    .filter((p) => SOURCE_EXT.test(p) && !NON_SOURCE_DIRS.test(p) && existsSync(join(repoRoot, p)))
    .map((path) => {
      const text = readFileSync(join(repoRoot, path), "utf8");
      return { path, lines: countLines(text), generated: isGenerated(path, text) };
    });
  const { errors, warnings } = evaluate(files, loadExceptions());
  for (const w of warnings) console.warn(`warn  ${w}`);
  for (const e of errors) console.error(`error ${e}`);
  console.log(`size: ${files.length} files, ${errors.length} errors, ${warnings.length} warnings`);
  process.exitCode = errors.length ? 1 : 0;
}

if (isMain(import.meta.url)) main();
