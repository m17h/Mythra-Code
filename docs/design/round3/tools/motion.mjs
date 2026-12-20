// Motion clips of the round 3 prototype: a real-time WebM and a contact sheet for each clip.
//   node docs/design/round3/tools/motion.mjs           every clip into ../motion
//   node docs/design/round3/tools/motion.mjs 04 05     only clips whose name starts with 04 or 05
//   --out <dir>   write somewhere else (critique rounds use the scratchpad)
//
// How it works. Screenshots can't keep up with 60 fps, so the page runs slowed down: Chrome's
// animation timeline plays at 1/SLOW speed (CDP Animation.setPlaybackRate, which covers CSS
// transitions, CSS animations and the Web Animations the prototype starts), and the prototype's own
// demo timers and clock are slowed by the same factor (?slow=SLOW, core.js MC.wait and MC.now).
// Frames are grabbed as fast as Chrome returns them, stamped with their time on the slowed clock,
// then resampled to 50 fps at real speed. The clip therefore shows the real durations and easings.
// A drawn pointer shows where each click lands; it is the recorder's, not part of the design.
//
// Needs playwright-core from ~/.claude/tools/screenshot (see the global CLAUDE.md on this PC) and
// the ffmpeg that Playwright installs under %LOCALAPPDATA%\ms-playwright (WebM: VP9 or VP8, whichever it has).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(join(homedir(), ".claude", "tools", "screenshot", "package.json"));
const { chromium } = require("playwright-core");
const here = dirname(fileURLToPath(import.meta.url));
const index = pathToFileURL(join(here, "..", "index.html")).href;

const SLOW = 8;
const FPS = 50;
const W = 1280;
const H = 800;

const args = process.argv.slice(2);
const opt = { out: join(here, "..", "motion") };
const only = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") opt.out = args[++i];
  else only.push(args[i]);
}

/* Playwright's ffmpeg builds differ: newer ones encode VP9, older ones VP8. Use whichever is there. */
let encoder = null;
function ffmpeg() {
  if (encoder) return encoder;
  const base = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "ms-playwright");
  const dirs = existsSync(base) ? readdirSync(base).filter((d) => d.startsWith("ffmpeg-")).sort().reverse() : [];
  for (const d of dirs) {
    const exe = join(base, d, "ffmpeg-win64.exe");
    if (!existsSync(exe)) continue;
    const list = spawnSync(exe, ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout || "";
    if (/\slibvpx-vp9\s/.test(list)) return (encoder = { exe, codec: ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "24", "-row-mt", "1"] });
    if (/\slibvpx\s/.test(list)) return (encoder = { exe, codec: ["-c:v", "libvpx", "-b:v", "2M", "-crf", "8", "-qmin", "0", "-qmax", "36"] });
  }
  throw new Error("No ffmpeg with a WebM encoder under ms-playwright. Install one with: npx playwright install ffmpeg");
}

/* The recorder's pointer: drawn in the page, moved with a transition so it slows with everything else. */
const POINTER = `(() => {
  const p = document.createElement("div");
  p.id = "rec-pointer";
  p.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M4 2.5v15.2l4.1-3.9 2.6 6 2.7-1.2-2.6-5.9h5.7z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  Object.assign(p.style, { position: "fixed", left: "0", top: "0", zIndex: "2147483647", pointerEvents: "none",
    transform: "translate(-40px,-40px)", transition: "transform 420ms cubic-bezier(0.3,0.7,0.2,1)", filter: "drop-shadow(0 1px 1px rgb(0 0 0 / .3))" });
  const ring = document.createElement("div");
  Object.assign(ring.style, { position: "fixed", left: "-14px", top: "-14px", width: "28px", height: "28px", borderRadius: "50%",
    background: "rgb(120 120 130 / .28)", zIndex: "2147483646", pointerEvents: "none", opacity: "0" });
  addEventListener("DOMContentLoaded", () => { document.body.append(ring, p); });
  // When the page really handled the input (screenshots can hold the input queue for a moment)
  addEventListener("click", () => { window.__inputAt = Date.now(); }, true);
  addEventListener("keydown", () => { window.__inputAt = Date.now(); }, true);
  // Optional probe: where chosen elements are, every frame, for checking that things move together
  window.__probe = (sels) => {
    const out = (window.__probed = []);
    const tick = () => {
      out.push([Date.now(), sels.map((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })]);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  window.__pointer = {
    to(x, y) { p.style.transform = "translate(" + (x - 3) + "px," + (y - 2) + "px)"; },
    press(x, y) { ring.animate([{ transform: "translate(" + x + "px," + y + "px) scale(.4)", opacity: .9 }, { transform: "translate(" + x + "px," + y + "px) scale(1.25)", opacity: 0 }], { duration: 380, easing: "ease-out" }); },
  };
})();`;

/* ───────── The clips ─────────
 * Each script drives the page through `c` (all waits are in real-speed milliseconds).
 * sheet: frames for the contact sheet, as offsets from a mark, cropped to the part that moves. */
const CLIPS = [
  {
    name: "01-sidebar", mode: "dark", route: "#/thread/queue",
    probe: [".sidebar", '[data-flip="tb-left"]', '[data-flip="col"]', '[data-flip="strip"]'],
    async run(c) {
      await c.hold(500);
      await c.click('#toolbar [data-act="sidebar"]', "close");
      await c.hold(900);
      await c.click('#toolbar [data-act="sidebar"]', "open");
      await c.hold(900);
      await c.click('[data-act="toggle-proj"][data-id="mc"]', "fold");
      await c.hold(800);
      await c.click('[data-act="toggle-proj"][data-id="mc"]', "unfold");
      await c.hold(900);
    },
    sheet: { at: "close", offsets: [0, 16, 33, 50, 83, 117, 167, 233], crop: { x: 0, y: 0, w: 900, h: 520 }, scale: 0.42 },
  },
  {
    name: "02-panel", mode: "light", route: "#/thread/queue",
    async run(c) {
      await c.hold(500);
      await c.click('.runc [data-act="run-output"]', "run");
      await c.hold(1000);
      await c.click('#toolbar [data-act="terminal"]', "term");
      await c.hold(1000);
      await c.click('.arow[data-id="tests"]', "agent");
      await c.hold(1100);
      await c.click('.pv-head [data-act="panel-close"]', "close");
      await c.hold(900);
    },
    sheet: { at: "run", offsets: [0, 40, 80, 120, 160, 200, 260, 340], crop: { x: 300, y: 0, w: 980, h: 620 }, scale: 0.4 },
  },
  {
    name: "03-settings", mode: "dark", route: "#/thread/queue",
    async run(c) {
      await c.hold(500);
      await c.click('.sb-foot [data-act="settings"]', "open");
      await c.hold(1000);
      await c.click('.lay-nav [data-id="general"]', "nav");
      await c.hold(700);
      await c.click('.lay-nav [data-id="appearance"]');
      await c.hold(800);
      await c.click('[data-act="ap:accent:blue"]', "accent");
      await c.hold(700);
      await c.click('[data-act="ap:mode:light"]', "light");
      await c.hold(900);
      await c.click('[data-act="ap:mode:dark"]');
      await c.hold(600);
      await c.click('[data-act="ap:accent:orange"]');
      await c.hold(600);
      await c.key("Escape", "close");
      await c.hold(900);
    },
    sheet: { at: "open", offsets: [0, 40, 80, 120, 160, 200, 260, 340], crop: { x: 256, y: 0, w: 1024, h: 640 }, scale: 0.36 },
  },
  {
    name: "04-approval", mode: "light", route: "#/thread/queue?phase=pre",
    async run(c) {
      await c.hold(700);
      await c.eval("__demo.requestArrives(0)", "arrive");
      await c.hold(1900);
      await c.click('.req [data-act="allow"].key', "allow");
      await c.hold(2200);
    },
    sheet: { at: "arrive", offsets: [0, 40, 80, 120, 170, 220, 300, 420, 600, 900], crop: { x: 380, y: 150, w: 780, h: 520 }, scale: 0.4, cols: 5 },
  },
  {
    name: "05-landing", mode: "dark", route: "#/thread/queue",
    async run(c) {
      await c.hold(600);
      await c.click('.req [data-act="allow"].key', "allow");
      await c.hold(8400);
    },
    // From the last check turning green to the landing card: allow + 6060 … the sheen
    sheet: { at: "allow", offsets: [5900, 6130, 6300, 6510, 6560, 6620, 6700, 6900, 6980, 7040, 7120, 7300], crop: { x: 380, y: 150, w: 780, h: 650 }, scale: 0.36, cols: 6 },
  },
  {
    name: "06-new-thread", mode: "dark", route: "#/thread/queue",
    async run(c) {
      await c.hold(500);
      await c.click('.sb-nav [data-act="new"]', "new");
      await c.hold(2000);
      await c.click(".vw .cz-field");
      await c.type("Add a reset button to the usage chart");
      await c.hold(400);
      await c.key("Enter", "send");
      await c.hold(2400);
    },
    sheet: { at: "new", offsets: [0, 60, 120, 200, 300, 420, 560, 720, 900, 1100, 1300, 1600], crop: { x: 380, y: 120, w: 780, h: 560 }, scale: 0.34, cols: 6 },
  },
  {
    name: "07-palette-and-menus", mode: "light", route: "#/thread/queue",
    async run(c) {
      await c.hold(500);
      await c.key("Control+K", "palette");
      await c.hold(700);
      await c.type("rec");
      await c.hold(500);
      await c.key("ArrowDown");
      await c.hold(300);
      await c.key("Escape");
      await c.hold(700);
      await c.click('.runc [data-pop="run-menu"]', "menu");
      await c.hold(900);
      await c.key("Escape");
      await c.hold(400);
      await c.click('.vw .cz [data-pop="model"]', "model");
      await c.hold(1000);
      await c.key("Escape");
      await c.hold(600);
    },
    sheet: { at: "palette", offsets: [0, 30, 60, 90, 120, 160, 200, 260], crop: { x: 256, y: 60, w: 1024, h: 560 }, scale: 0.36 },
  },
  {
    name: "08-desk", mode: "light", route: "#/desk",
    async run(c) {
      await c.hold(600);
      await c.key("j", "select");
      await c.hold(900);
      await c.click('.dk.req .btn.key', "answer");
      await c.hold(1200);
    },
    sheet: { at: "answer", offsets: [0, 40, 80, 120, 160, 220, 300, 420], crop: { x: 256, y: 120, w: 1024, h: 560 }, scale: 0.36 },
  },
  {
    name: "09-project", mode: "dark", route: "#/thread/queue",
    async run(c) {
      await c.hold(500);
      await c.click(".crumb .up", "open");
      await c.hold(1000);
      await c.click('.layers [data-id="core"]', "layer");
      await c.hold(900);
      await c.click('.lay-nav [data-id="agents"]', "agents");
      await c.hold(900);
      await c.click('.lay-head [data-act="layer-close"]', "close");
      await c.hold(900);
    },
    sheet: { at: "open", offsets: [0, 40, 80, 120, 160, 200, 260, 340], crop: { x: 256, y: 0, w: 1024, h: 640 }, scale: 0.36 },
  },
];

async function record(browser, clip) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, colorScheme: clip.mode });
  await ctx.addInitScript(POINTER);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const sep = clip.route.includes("?") ? "&" : "?";
  await page.goto(`${index}${clip.route}${sep}mode=${clip.mode}&slow=${SLOW}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Animation.enable");
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });

  const frames = [];
  const marks = {};
  let t0 = Date.now();
  const clock = () => (Date.now() - t0) / SLOW;
  let on = true;
  const grabbing = (async () => {
    while (on) {
      const a = Date.now();
      const buf = await page.screenshot({ type: "jpeg", quality: 92 });
      frames.push({ t: ((a + Date.now()) / 2 - t0) / SLOW, buf });
    }
  })();
  t0 = Date.now();
  const where = async (sel) => {
    const box = await page.locator(sel).first().boundingBox();
    if (!box) throw new Error(`${clip.name}: nothing to click at ${sel}`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const c = {
    hold: (ms) => page.waitForTimeout(ms * SLOW),
    mark: (name) => { if (name) marks[name] = clock(); },
    async markInput(name) {
      if (!name) return;
      const at = await page.evaluate(() => window.__inputAt);
      marks[name] = (at - t0) / SLOW;
    },
    async click(sel, name) {
      const p = await where(sel);
      await page.evaluate(([x, y]) => window.__pointer.to(x, y), [p.x, p.y]);
      await page.mouse.move(p.x, p.y);
      await c.hold(460);
      await page.evaluate(([x, y]) => window.__pointer.press(x, y), [p.x, p.y]);
      await page.mouse.down();
      await page.mouse.up();
      await c.markInput(name);
    },
    async key(k, name) { await page.keyboard.press(k); await c.markInput(name); },
    async type(text) { await page.keyboard.type(text, { delay: 45 * SLOW }); },
    async eval(code, name) { await page.evaluate(`window.__inputAt = Date.now(); ${code}`); await c.markInput(name); },
  };
  if (clip.probe) await page.evaluate((s) => window.__probe(s), clip.probe);
  await clip.run(c);
  on = false;
  await grabbing;
  if (clip.probe) {
    const rows = await page.evaluate(() => window.__probed);
    const m = marks[clip.sheet.at];
    console.log(`  probe after "${clip.sheet.at}" (ms → ${clip.probe.join(" | ")})`);
    for (const o of [0, 16, 33, 50, 67, 83, 100, 133, 167, 200, 233, 267, 300]) {
      const r = rows.find((x) => (x[0] - t0) / SLOW >= m + o);
      if (r) console.log(`  ${String(o).padStart(4)}  ${r[1].map((v) => (v ? v.join(",") : "-").padEnd(10)).join(" ")}`);
    }
  }
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
  await ctx.close();
  return { frames, marks, duration: clock(), errors };
}

/* The latest frame taken at or before time t */
function frameAt(frames, t) {
  let lo = 0;
  let hi = frames.length - 1;
  if (t <= frames[0].t) return frames[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  return frames[lo];
}

function encode(frames, duration, file) {
  return new Promise((resolve, reject) => {
    const { exe, codec } = ffmpeg();
    const ff = spawn(exe, [
      "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(FPS), "-i", "pipe:0",
      "-an", ...codec, "-deadline", "good", "-cpu-used", "2", "-pix_fmt", "yuv420p", "-y", file,
    ]);
    let err = "";
    ff.stderr.on("data", (d) => { err += d; });
    ff.on("error", reject);
    ff.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err}`))));
    ff.stdin.on("error", () => {});
    (async () => {
      for (let t = 0; t <= duration; t += 1000 / FPS) {
        if (!ff.stdin.write(frameAt(frames, t).buf)) await new Promise((r) => ff.stdin.once("drain", r));
      }
      ff.stdin.end();
    })();
  });
}

async function contactSheet(browser, clip, rec, file) {
  const s = clip.sheet;
  const t0 = rec.marks[s.at];
  if (t0 === undefined) throw new Error(`${clip.name}: no mark ${s.at}`);
  const shots = s.offsets.map((o) => ({ label: `+${o} ms`, b64: frameAt(rec.frames, t0 + o).buf.toString("base64") }));
  const page = await browser.newPage();
  const png = await page.evaluate(async ({ shots, s, dark, title }) => {
    const cols = s.cols || 4;
    const cw = Math.round(s.crop.w * s.scale);
    const ch = Math.round(s.crop.h * s.scale);
    const pad = 16;
    const lab = 22;
    const rows = Math.ceil(shots.length / cols);
    const c = document.createElement("canvas");
    c.width = pad + cols * (cw + pad);
    c.height = 40 + rows * (ch + lab + pad);
    const g = c.getContext("2d");
    g.fillStyle = dark ? "#151518" : "#f3f3f5";
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = dark ? "#d8d8dc" : "#2a2a30";
    g.font = "600 14px 'Segoe UI Variable Text', 'Segoe UI', sans-serif";
    g.fillText(title, pad, 26);
    g.font = "12px 'Segoe UI Variable Text', 'Segoe UI', sans-serif";
    for (let i = 0; i < shots.length; i++) {
      const im = new Image();
      im.src = `data:image/jpeg;base64,${shots[i].b64}`;
      await im.decode();
      const x = pad + (i % cols) * (cw + pad);
      const y = 40 + Math.floor(i / cols) * (ch + lab + pad);
      g.imageSmoothingQuality = "high";
      g.drawImage(im, s.crop.x, s.crop.y, s.crop.w, s.crop.h, x, y + lab, cw, ch);
      g.strokeStyle = dark ? "#2c2c32" : "#d6d6dc";
      g.strokeRect(x - 0.5, y + lab - 0.5, cw + 1, ch + 1);
      g.fillStyle = dark ? "#a0a0a8" : "#5a5a64";
      g.fillText(shots[i].label, x, y + 15);
    }
    return c.toDataURL("image/png").split(",")[1];
  }, { shots, s, dark: clip.mode === "dark", title: `${clip.name}  ·  frames after “${s.at}”, real time` });
  await page.close();
  writeFileSync(file, Buffer.from(png, "base64"));
}

mkdirSync(opt.out, { recursive: true });
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
let failures = 0;
try {
  for (const clip of CLIPS) {
    if (only.length && !only.some((p) => clip.name.startsWith(p))) continue;
    const started = Date.now();
    const rec = await record(browser, clip);
    const webm = join(opt.out, `${clip.name}.webm`);
    await encode(rec.frames, rec.duration, webm);
    if (clip.sheet) await contactSheet(browser, clip, rec, join(opt.out, `${clip.name}.png`));
    const gaps = rec.frames.slice(1).map((f, i) => f.t - rec.frames[i].t);
    const worst = Math.max(...gaps).toFixed(1);
    const status = rec.errors.length ? "✗" : "✓";
    if (rec.errors.length) failures++;
    console.log(`${status} ${clip.name}: ${(rec.duration / 1000).toFixed(1)} s, ${rec.frames.length} frames (largest gap between frames ${worst} ms), took ${((Date.now() - started) / 1000).toFixed(0)} s${rec.errors.length ? ` · ${rec.errors.join(" | ")}` : ""}`);
  }
} finally {
  await browser.close();
}
process.exitCode = failures ? 1 : 0;
