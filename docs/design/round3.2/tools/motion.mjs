// Motion clips of the round 3.2 prototype: a real-time WebM, an animated GIF (plays on a phone) and
// a contact sheet for each clip.
//   node docs/design/round3.2/tools/motion.mjs         every clip into ../motion
//   node docs/design/round3.2/tools/motion.mjs 02      only clips whose name starts with 02
//   --out <dir>        write somewhere else (critique rounds use the scratchpad)
//   --gifenc <file>    gifenc's dist/gifenc.esm.js (or set GIFENC); without it, no GIFs are written
//   --no-gif           skip the GIFs
//
// GIFs. There is no ffmpeg with a GIF encoder on this PC, so the GIF is encoded in Chrome with gifenc
// (npm i gifenc in a scratch folder; it is ~9 kB of plain JS, loaded into a blank page). Frames are the
// same slowed-down captures as the WebM, resampled to GIF_FPS, scaled to GIF_W, quantised to one
// palette for the whole clip, and every pixel that didn't change since the last frame is written as
// transparent (disposal 1), which keeps a 6-10 s clip well under 4 MB.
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
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
const GIF_W = 960;
const GIF_FRAME_MS = 60; // ≈16.7 fps; GIF delays are whole hundredths of a second

const args = process.argv.slice(2);
const opt = { out: join(here, "..", "motion"), gifenc: process.env.GIFENC || "", gif: true };
const only = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") opt.out = args[++i];
  else if (args[i] === "--gifenc") opt.gifenc = args[++i];
  else if (args[i] === "--no-gif") opt.gif = false;
  else only.push(args[i]);
}
if (opt.gif && !opt.gifenc) console.log("No --gifenc <path to gifenc.esm.js> (or GIFENC): writing WebM and contact sheets only.");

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
    // Rule 23: a chart opens full size out of its frame; Source shows what the agent sent; arrows step
    // through the thread's visuals; Esc shrinks the last one back into its own frame.
    name: "01-visuals", mode: "light", route: "#/thread/hero?agents=0&scroll=js",
    async run(c) {
      await c.hold(600);
      await c.click('.vis[data-vid="js"] .vis-hit', "open");
      await c.hold(1300);
      await c.click('.lb-seg [data-id="source"]', "source");
      await c.hold(1200);
      await c.click('.lb-seg [data-id="preview"]');
      await c.hold(700);
      await c.key("ArrowRight", "next");
      await c.hold(1100);
      await c.key("ArrowRight");
      await c.hold(1300);
      await c.key("Escape", "close");
      await c.hold(1400);
    },
    sheets: [
      { at: "open", offsets: [0, 40, 80, 120, 160, 200, 260, 360], crop: { x: 0, y: 0, w: 1280, h: 800 }, scale: 0.25 },
      { at: "close", offsets: [0, 40, 80, 120, 160, 200, 260, 360], crop: { x: 0, y: 0, w: 1280, h: 800 }, scale: 0.25 },
    ],
  },
  {
    // Rule 25: Settings opens over the thread, the close-window choice switches, and closing the
    // window with agents at work asks once: stop them and quit, or cancel.
    name: "02-settings-and-quit", mode: "dark", route: "#/thread/queue?agents=0",
    async run(c) {
      await c.hold(500);
      await c.click('#sidebar [data-act="settings"]', "open");
      await c.hold(1200);
      await c.click('.choice[data-id="tray"]', "tray");
      await c.hold(900);
      await c.click('.choice[data-id="quit"]');
      await c.hold(800);
      await c.click('[data-act="set-sec"][data-id="subagents"]');
      await c.hold(1300);
      await c.key("Escape", "close");
      await c.hold(900);
      await c.click('.caption [data-act="quit"]', "quit");
      await c.hold(1700);
      await c.click('.dlg-box [data-act="quit-cancel"]', "cancel");
      await c.hold(900);
    },
    sheets: [
      { at: "open", offsets: [0, 40, 80, 120, 160, 200, 260, 360], crop: { x: 0, y: 0, w: 1280, h: 800 }, scale: 0.25 },
      { at: "quit", offsets: [0, 40, 80, 120, 160, 200, 260, 360], crop: { x: 256, y: 150, w: 1024, h: 500 }, scale: 0.3 },
    ],
  },
  {
    // Rule 22: the Agents panel with each agent's real provider mark; arrow keys move through it,
    // and the model picker shows the same marks.
    name: "03-agents-logos", mode: "light", route: "#/thread/queue?agents=0",
    async run(c) {
      await c.hold(500);
      await c.click('#toolbar [data-act="toggle-agents"]', "open");
      await c.hold(1100);
      await c.eval('document.querySelector(".agents [tabindex=\\"0\\"]").focus()');
      await c.hold(300);
      for (let i = 0; i < 4; i++) { await c.key("ArrowDown"); await c.hold(380); }
      await c.key("End"); await c.hold(500);
      await c.key("Home"); await c.hold(700);
      await c.click('.cz [data-pop="model"]', "model");
      await c.hold(1500);
      await c.key("Escape");
      await c.hold(700);
    },
    sheet: { at: "open", offsets: [0, 33, 67, 100, 150, 200, 280, 400], crop: { x: 256, y: 0, w: 1024, h: 560 }, scale: 0.36 },
  },
  {
    // Weak spot fixed: into a sub-agent and back, by the Back button and by Alt+←, both to the same
    // place in the thread.
    name: "04-subagent-and-back", mode: "dark", route: "#/thread/queue?agents=1",
    async run(c) {
      await c.hold(500);
      await c.click('.agents .ag-row[data-id="tests"]', "push");
      await c.hold(1400);
      await c.click('#toolbar .backb', "pop");
      await c.hold(1100);
      await c.click('.agents .ag-row[data-id="migrate"]', "push2");
      await c.hold(1300);
      await c.key("Alt+ArrowLeft", "alt");
      await c.hold(1400);
    },
    sheets: [
      { at: "push", offsets: [0, 40, 80, 120, 160, 200, 260, 340], crop: { x: 256, y: 0, w: 744, h: 400 }, scale: 0.5 },
      { at: "alt", offsets: [0, 40, 80, 120, 160, 240, 500, 1000], crop: { x: 256, y: 0, w: 744, h: 400 }, scale: 0.5 },
    ],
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
  try {
    await clip.run(c);
  } finally {
    on = false;
    await grabbing.catch(() => {});
  }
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

/* The GIF, encoded in a blank Chrome page with gifenc (see the top of this file). */
async function gif(browser, rec, file) {
  const src = readFileSync(opt.gifenc, "utf8").replace(/export\s*\{([^}]*)\};?/, (_, names) =>
    `window.gifenc = {${names.split(",").map((p) => { const [a, b] = p.trim().split(/\s+as\s+/); return `${b || a}: ${a}`; }).join(", ")}};`);
  const page = await browser.newPage();
  await page.addScriptTag({ content: src });
  const gh = Math.round((H * GIF_W) / W);
  await page.evaluate(({ w, h }) => {
    const c = new OffscreenCanvas(w, h);
    window.__g = { c, g: c.getContext("2d", { willReadFrequently: true }), w, h, enc: window.gifenc.GIFEncoder(), prev: null, pal: null, held: null };
  }, { w: GIF_W, h: gh });
  // One palette for the clip, from frames spread through it (255 colours; index 255 is "unchanged")
  const picks = [0.02, 0.2, 0.35, 0.5, 0.65, 0.8, 0.98].map((f) => frameAt(rec.frames, rec.duration * f).buf.toString("base64"));
  await page.evaluate(async (list) => {
    const G = window.__g;
    const all = new Uint8ClampedArray(G.w * G.h * 4 * list.length);
    for (let i = 0; i < list.length; i++) {
      const bmp = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${list[i]}`)).blob());
      G.g.drawImage(bmp, 0, 0, G.w, G.h);
      all.set(G.g.getImageData(0, 0, G.w, G.h).data, i * G.w * G.h * 4);
    }
    G.pal = window.gifenc.quantize(all, 255);
    G.pal.push([255, 0, 255]);
  }, picks);
  // Frames: identical consecutive frames are merged into one longer frame
  let last = null;
  const steps = [];
  for (let t = 0; t <= rec.duration; t += GIF_FRAME_MS) {
    const f = frameAt(rec.frames, t);
    if (f === last) steps[steps.length - 1].ms += GIF_FRAME_MS;
    else steps.push({ f, ms: GIF_FRAME_MS });
    last = f;
  }
  for (const s of steps) {
    await page.evaluate(async ({ b64, ms }) => {
      const G = window.__g;
      const { applyPalette } = window.gifenc;
      const bmp = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b64}`)).blob());
      G.g.drawImage(bmp, 0, 0, G.w, G.h);
      const idx = applyPalette(G.g.getImageData(0, 0, G.w, G.h).data, G.pal.slice(0, 255));
      const out = new Uint8Array(idx);
      if (G.prev) for (let i = 0; i < out.length; i++) if (out[i] === G.prev[i]) out[i] = 255;
      const first = !G.prev;
      G.enc.writeFrame(out, G.w, G.h, { palette: first ? G.pal : undefined, delay: ms, transparent: !first, transparentIndex: 255, dispose: 1, repeat: 0 });
      G.prev = idx;
    }, { b64: s.f.buf.toString("base64"), ms: s.ms });
  }
  const b64 = await page.evaluate(() => {
    const G = window.__g;
    G.enc.finish();
    const bytes = G.enc.bytes();
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  await page.close();
  const buf = Buffer.from(b64, "base64");
  writeFileSync(file, buf);
  return { frames: steps.length, mb: buf.length / 1048576 };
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
    for (const sh of clip.sheets || []) await contactSheet(browser, { ...clip, sheet: sh }, rec, join(opt.out, `${clip.name}-${sh.at}.png`));
    const g = opt.gif && opt.gifenc ? await gif(browser, rec, join(opt.out, `${clip.name}.gif`)) : null;
    if (g) console.log(`  gif: ${GIF_W} px wide, ${g.frames} frames, ${g.mb.toFixed(2)} MB${g.mb > 4 ? "  ← over 4 MB" : ""}`);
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
