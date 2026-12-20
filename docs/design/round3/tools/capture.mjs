// Screenshots of the round 3 prototype, light and dark, with this PC's Chrome.
//   node docs/design/round3/tools/capture.mjs              every shot into ../shots
//   node docs/design/round3/tools/capture.mjs b-thread     only shots whose name starts with b-thread
//   --out <dir>  write somewhere else (critique rounds use the scratchpad)   --dpr 2  sharper
// Uses playwright-core from the screenshot tool in ~/.claude/tools/screenshot (see the global
// CLAUDE.md on this PC). Every URL is a state of the prototype: the flags are documented in README.md.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(join(homedir(), ".claude", "tools", "screenshot", "package.json"));
const { chromium } = require("playwright-core");
const here = dirname(fileURLToPath(import.meta.url));
const index = pathToFileURL(join(here, "..", "index.html")).href;

const args = process.argv.slice(2);
const opt = { out: join(here, "..", "shots"), dpr: 1 };
const only = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") opt.out = args[++i];
  else if (args[i] === "--dpr") opt.dpr = Number(args[++i]);
  else only.push(args[i]);
}

// [file name, route and flags, { w, h, modes }]
const SHOTS = [
  ["a-new-thread", "#/new"],
  ["b-thread", "#/thread/queue"],
  ["b-thread-1280", "#/thread/queue", { w: 1280, h: 800 }],
  ["b-thread-1920", "#/thread/queue", { w: 1920, h: 1080 }],
  ["c-run", "#/thread/queue?panel=run"],
  ["d-terminal", "#/thread/queue?panel=term&terms=2"],
  ["e-subagent", "#/thread/queue?panel=agent:tests"],
  ["f-desk", "#/desk"],
  ["g-receipt", "#/receipt"],
  ["h-project-instructions", "#/thread/queue?layer=project&sec=instructions"],
  ["h-project-agents", "#/thread/queue?layer=project&sec=agents"],
  ["i-setup", "#/thread/queue?layer=setup&step=2"],
  ["j-settings-appearance", "#/thread/queue?layer=settings&sec=appearance"],
  ["k-usage", "#/usage"],
  ["l-palette", "#/thread/queue?palette=1"],
  ["m-empty", "#/new?states=empty"],
  ["m-loading", "#/thread/queue?states=loading"],
  ["m-error", "#/thread/digest?states=error"],
  ["n-landed", "#/thread/queue?phase=landed"],
  ["o-strip-sheet", "#/thread/queue?pop=strip-agents"],
  ["p-narrow", "#/thread/queue", { w: 1024, h: 700 }],
];

mkdirSync(opt.out, { recursive: true });
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
let failures = 0;
try {
  for (const [name, route, o = {}] of SHOTS) {
    if (only.length && !only.some((p) => name.startsWith(p))) continue;
    for (const mode of o.modes || ["light", "dark"]) {
      const ctx = await browser.newContext({ viewport: { width: o.w || 1440, height: o.h || 900 }, deviceScaleFactor: opt.dpr, colorScheme: mode });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      const sep = route.includes("?") ? "&" : "?";
      await page.goto(`${index}${route}${sep}mode=${mode}&still=1`);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      const file = join(opt.out, `${name}-${mode}.png`);
      await page.screenshot({ path: file });
      if (errors.length) { failures++; console.log(`✗ ${name}-${mode}: ${errors.join(" | ")}`); }
      else console.log(`✓ ${name}-${mode}`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
process.exitCode = failures ? 1 : 0;
