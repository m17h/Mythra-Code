// Where a program the tests start is, in plain JavaScript: a test run bundles them once
// (scripts/test-bundles), because Node takes as long to strip a small program's types as to start.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

let bundles: Record<string, string> | undefined;

/** The bundle of this TypeScript program, or the program itself outside a test run. */
export function builtScript(source: URL): string {
  const list = process.env.MYTHRA_TEST_BUNDLES;
  bundles ??= list ? (JSON.parse(readFileSync(list, "utf8")) as Record<string, string>) : {};
  const path = fileURLToPath(source);
  return bundles[path] ?? path;
}
