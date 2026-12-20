// Screenshots of the round 3.2 prototype, light and dark, with this PC's Chrome.
//   node docs/design/round3.2/tools/capture.mjs            every shot into ../shots
//   node docs/design/round3.2/tools/capture.mjs b-thread   only shots whose name starts with b-thread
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
  // Visuals in the conversation (rule 23)
  ["a-visuals-1280", "#/thread/hero?agents=0&scroll=js", L],
  ["a-visuals-1920", "#/thread/hero?agents=1&scroll=js", XL],
  ["b-visuals-images-1280", "#/thread/hero?agents=0&scroll=shot", L],
  ["b-visuals-images-1920", "#/thread/hero?agents=1&scroll=art", XL],
  ["c-visual-blocked-1280", "#/thread/hero?agents=0&scroll=lh", L],
  ["c-visual-blocked-1920", "#/thread/hero?agents=1&scroll=lh", XL],
  ["d-visual-loading-1280", "#/thread/hero?agents=0&scroll=flow&vis=loading", L],
  ["e-full-chart-1280", "#/thread/hero?agents=0&scroll=js&lb=js", L],
  ["e-full-chart-1920", "#/thread/hero?agents=1&scroll=js&lb=js", XL],
  ["f-full-source-1280", "#/thread/hero?agents=0&scroll=flow&lb=flow&lbtab=source", L],
  ["f-full-source-1920", "#/thread/hero?agents=1&scroll=flow&lb=flow&lbtab=source", XL],
  ["g-full-html-1920", "#/thread/hero?agents=1&scroll=flow&lb=flow", XL],
  ["h-full-screenshot-1280", "#/thread/hero?agents=0&scroll=shot&lb=shot", L],
  ["h-full-screenshot-1920", "#/thread/hero?agents=1&scroll=shot&lb=shot", XL],
  ["i-full-image-1280", "#/thread/hero?agents=0&scroll=art&lb=art", L],
  // Inbox, the plain name for the Desk (rule 24)
  ["j-inbox-1280", "#/inbox?agents=1&phase=asking", L],
  ["j-inbox-1920", "#/inbox?agents=1&phase=asking", XL],
  ["k-inbox-empty-1280", "#/inbox?agents=0&inbox=clear", L],
  // Settings (rule 25)
  ["l-settings-general-1280", "#/thread/queue?agents=1&layer=settings&sec=general", L],
  ["l-settings-general-1920", "#/thread/queue?agents=1&layer=settings&sec=general", XL],
  ["m-title-model-1280", "#/thread/queue?agents=1&layer=settings&sec=general&pop=title-model", L],
  ["n-settings-subagents-1280", "#/thread/queue?agents=1&layer=settings&sec=subagents", L],
  ["n-settings-subagents-1920", "#/thread/queue?agents=1&layer=settings&sec=subagents&guide=filled", XL],
  ["o-quit-dialog-1280", "#/thread/queue?agents=1&dialog=quit", L],
  ["o-quit-dialog-1920", "#/thread/queue?agents=1&dialog=quit", XL],
  ["p-settings-providers-1280", "#/thread/queue?agents=1&layer=settings&sec=providers", L],
  // Real logos (rule 22)
  ["q-agents-logos-1280", "#/thread/queue?agents=1&pop=model", L],
  ["q-agents-logos-1920", "#/thread/queue?agents=1", XL],
  ["r-subagent-1280", "#/agent/tests?agents=1", L],
  ["r-subagent-1920", "#/agent/migrate?agents=1", XL],
  ["s-usage-1280", "#/usage?agents=0", L],
  ["t-asking-1280", "#/thread/queue?agents=1&phase=asking", L],
  // Round 3.1's cheap weak spots
  ["u-done-when-1280", "#/thread/queue?agents=0&pins=1", L],
  ["v-details-1280", "#/thread/queue?agents=1&pop=details", L],
  ["w-drawer-800-1280", "#/thread/queue?agents=1&drawer=run", L],
  ["x-agents-keys-1280", "#/thread/queue?agents=1&agfocus=migrate", L],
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
