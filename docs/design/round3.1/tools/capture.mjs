// Screenshots of the round 3.1 prototype, light and dark, with this PC's Chrome.
//   node docs/design/round3.1/tools/capture.mjs            every shot into ../shots
//   node docs/design/round3.1/tools/capture.mjs b-thread   only shots whose name starts with b-thread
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

// [file name, route and flags, { w, h, modes }]. Every shot is at one of the two sizes Morgan judges
// at: 1280×800 (a laptop) and 1920×1080 (a desktop monitor).
const L = { w: 1280, h: 800 };
const XL = { w: 1920, h: 1080 };
const SHOTS = [
  ["a-thread-agents-1280", "#/thread/queue?agents=1", L],
  ["a-thread-agents-1920", "#/thread/queue?agents=1", XL],
  ["b-agents-hidden-1280", "#/thread/queue?agents=0", L],
  ["b-agents-hidden-1920", "#/thread/queue?agents=0", XL],
  ["c-subagent-1280", "#/agent/tests?agents=1", L],
  ["c-subagent-1920", "#/agent/tests?agents=0", XL],
  ["d-run-1280", "#/thread/queue?agents=1&drawer=run", L],
  ["d-run-1920", "#/thread/queue?agents=1&drawer=run", XL],
  ["e-terminal-1280", "#/thread/queue?agents=0&drawer=term&terms=2", L],
  ["e-terminal-1920", "#/thread/queue?agents=1&drawer=term&terms=2", XL],
  ["f-record-1280", "#/thread/queue?agents=0&rec=1", L],
  ["g-details-1280", "#/thread/queue?agents=1&pop=details", L],
  ["h-finished-1920", "#/thread/queue?agents=1&fin=queue&phase=done", XL],
  ["i-asking-1280", "#/thread/queue?agents=1&phase=asking", L],
  ["j-desk-1280", "#/desk?agents=1&phase=asking", L],
  ["k-new-thread-1920", "#/new?agents=0", XL],
  ["l-landed-1280", "#/thread/queue?agents=1&phase=landed", L],
  ["m-empty-1280", "#/new?states=empty&agents=1", L],
  ["n-narrow-1024", "#/thread/queue?agents=1", { w: 1024, h: 700 }],
];

mkdirSync(opt.out, { recursive: true });
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
let failures = 0;
try {
  for (const [name, route, o = {}] of SHOTS) {
    if (only.length && !only.some((p) => name.startsWith(p))) continue;
    for (const mode of o.modes || ["light", "dark"]) {
      const ctx = await browser.newContext({ viewport: { width: o.w || 1280, height: o.h || 800 }, deviceScaleFactor: opt.dpr, colorScheme: mode });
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
