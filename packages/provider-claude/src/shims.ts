// Windows launcher shims. The SDK spawns without a shell or PATHEXT lookup, and Node can't spawn a
// `.cmd` without one, so a bare `claude` or an npm/pnpm/WinGet shim never starts. Resolve the shim
// to the real `claude.exe` (or `cli.js`, which runs through node) and pass that absolute path.
// quirk: CLAUDE-056
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { win32 } from "node:path";

export interface ShimFs {
  exists(path: string): boolean;
  read(path: string): string;
  list(dir: string): string[];
}

export const nodeShimFs: ShimFs = {
  exists: (p) => existsSync(p),
  read: (p) => readFileSync(p, "utf8"),
  list: (d) => {
    try {
      return readdirSync(d);
    } catch {
      return [];
    }
  },
};

const TARGET = /\.(?:exe|js|mjs|cjs)$/i;

/**
 * The real program behind a `.cmd`/`.bat`/`.ps1` launcher, or null. Handles pnpm launchers
 * (`"%~dp0\..\claude.exe" %*`), npm node shims (`"%dp0%\node_modules\…\cli.js"`), the stock npm
 * layout next to the shim, and WinGet's `Links\claude.cmd` → `Packages\Anthropic.ClaudeCode_…`.
 */
export function resolveShim(shimPath: string, fs: ShimFs = nodeShimFs): string | null {
  const dir = win32.dirname(shimPath);
  let text = "";
  try {
    text = fs.read(shimPath);
  } catch {
    text = "";
  }
  const candidates: string[] = [];
  for (const m of text.matchAll(/"?(?:%~dp0|%dp0%|\$basedir)[\\/]?([^"%*\r\n]+?)"?(?=\s|$|")/gi)) {
    const rel = (m[1] ?? "").trim().replace(/\//g, "\\");
    if (TARGET.test(rel)) candidates.push(win32.resolve(dir, rel));
  }
  // npm's stock layout: <prefix>\claude.cmd next to <prefix>\node_modules\@anthropic-ai\claude-code.
  const pkg = win32.join(dir, "node_modules", "@anthropic-ai", "claude-code");
  candidates.push(win32.join(pkg, "bin", "claude.exe"), win32.join(pkg, "cli.js"));
  // WinGet: …\WinGet\Links\claude.cmd → …\WinGet\Packages\Anthropic.ClaudeCode_<id>\claude.exe
  if (win32.basename(dir).toLowerCase() === "links") {
    const packages = win32.join(win32.dirname(dir), "Packages");
    for (const name of fs.list(packages)) {
      if (name.toLowerCase().startsWith("anthropic.claudecode")) {
        candidates.push(win32.join(packages, name, "claude.exe"));
      }
    }
  }
  return candidates.find((c) => fs.exists(c)) ?? null;
}

export function isShim(path: string): boolean {
  return /\.(?:cmd|bat|ps1)$/i.test(path);
}
