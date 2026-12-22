// Why the harness lost a window: what WebView2's own crash report says it crashed in. An overlay hooked
// into it can do that (RivaTuner's `RTSSHooks64.dll`, PLATFORM-021), and so could our own change.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

/** The parts of a minidump's directory used here. */
const MODULES = 4;
const EXCEPTION = 6;
/** The size of one entry in its list of modules. */
const MODULE_BYTES = 108;

/** The file a crash report's exception was in, or null when the report doesn't say. */
function moduleOf(report: string): string | null {
  const b = readFileSync(report);
  const at = (type: number) => {
    const entries = Array.from(
      { length: b.readUInt32LE(8) },
      (_, i) => b.readUInt32LE(12) + i * 12,
    );
    const entry = entries.find((e) => b.readUInt32LE(e) === type);
    return entry === undefined ? null : b.readUInt32LE(entry + 8);
  };
  const modules = at(MODULES);
  const exception = at(EXCEPTION);
  if (modules === null || exception === null) return null;
  const address = b.readBigUInt64LE(exception + 24);
  for (let i = 0; i < b.readUInt32LE(modules); i++) {
    const m = modules + 4 + i * MODULE_BYTES;
    const base = b.readBigUInt64LE(m);
    if (address < base || address >= base + BigInt(b.readUInt32LE(m + 8))) continue;
    const name = b.readUInt32LE(m + 20);
    return basename(b.toString("utf16le", name + 4, name + 4 + b.readUInt32LE(name)));
  }
  return null;
}

/** What WebView2 crashed in since `since` (ms), by the reports in its profile folder. */
export function crashesIn(profile: string, since: number): string {
  const dir = join(profile, "EBWebView", "Crashpad", "reports");
  let reports: string[] = [];
  try {
    reports = readdirSync(dir)
      .map((f) => join(dir, f))
      .filter((f) => f.endsWith(".dmp") && statSync(f).mtimeMs >= since);
  } catch {
    // It crashed before it made the folder, or didn't crash.
  }
  if (!reports.length) return "WebView2 left no crash report";
  return `WebView2 crashed in ${reports.map((f) => moduleOf(f) ?? "an unknown module").join(", ")}`;
}
