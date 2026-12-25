import { type MythraClient, type TopicSubscription, utf8Suffix } from "@mythra/client";
import { FitAddon } from "@xterm/addon-fit";
import { type ILink, type ITheme, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { matches } from "../ui/keys.ts";
import { openLink } from "./data.ts";
import { findLinks, type LinkContext } from "./links.ts";

/**
 * One xterm per engine terminal, kept for the window's life (until the terminal closes), so hiding
 * the drawer or switching threads never loses a screen: its element is moved, not rebuilt. The host
 * holds the terminal's `output` subscription and writes exactly the bytes after the last one it
 * wrote (offsets count UTF-8 bytes), so a reconnect's fresh snapshot never repeats or drops output.
 * After a window reload a new host starts from the snapshot's retained tail.
 */
export interface TerminalInfo {
  id: string;
  outputId: string;
  cwd: string;
}

/** Keys that belong to the app, not the shell (VS Code skips the same ones). */
const APP_KEYS = ["Ctrl+J", "Ctrl+`", "Ctrl+Shift+A", "Ctrl+,"];

class TerminalHost {
  readonly term: Terminal;
  readonly #fit = new FitAddon();
  readonly #client: MythraClient;
  readonly #info: TerminalInfo;
  #sub: TopicSubscription | null;
  #unlisten: () => void;
  #end = 0;
  #started = false;
  #lastBuf: unknown = null;
  #resizeTimer = 0;
  /** On screen, and xterm knows it is. */
  #shown = false;
  #watch: IntersectionObserver | null = null;
  /** The line that says the shell ended, once it has. */
  #ending: string | null = null;
  /** Replayed writes in flight: old output, whose queries were answered when it first ran. */
  #replaying = 0;

  constructor(client: MythraClient, info: TerminalInfo) {
    this.#client = client;
    this.#info = info;
    this.term = new Terminal({
      fontFamily: "monospace", // until applyCodeFont, below
      lineHeight: 1.35,
      scrollback: 5000,
      cursorBlink: true,
      allowProposedApi: false,
      theme: themeFrom(document.documentElement),
      // node-pty runs ConPTY on Windows; xterm reflows correctly only when it knows.
      ...(/^[A-Za-z]:[\\/]/.test(info.cwd) ? { windowsPty: { backend: "conpty" as const } } : {}),
    });
    this.term.loadAddon(this.#fit);
    this.term.onData((data) => {
      // Replaying the saved screen makes xterm answer its queries (cursor position, device
      // attributes) again; those answers would reach the shell as typed text.
      if (this.#replaying > 0 && data.startsWith("\x1b")) return;
      void this.#client.call("terminal.input", { terminalId: info.id, data }).catch(() => {});
    });
    this.term.onResize(({ cols, rows }) => {
      window.clearTimeout(this.#resizeTimer);
      this.#resizeTimer = window.setTimeout(() => {
        void this.#client
          .call("terminal.resize", { terminalId: info.id, cols, rows })
          .catch(() => {});
      }, 60);
    });
    this.term.attachCustomKeyEventHandler((e) => this.#key(e));
    const ctx: LinkContext = { cwd: info.cwd };
    this.term.registerLinkProvider({
      provideLinks: (y, done) => done(linksOnRow(this.term, y, ctx)),
    });
    this.#sub = client.subscribe("output", { outputId: info.outputId });
    this.#unlisten = client.store.subscribe(() => this.#sync());
    this.#sync();
    this.applyCodeFont();
  }

  /**
   * Takes the code font and size from the tokens. xterm measures its columns once, when the option
   * is set, so the font has to be loaded by then: a late one would draw in the spare font's columns.
   */
  applyCodeFont(): void {
    const family = cssVar("--font-mono") || "monospace";
    const size = px(cssVar("--text-code-size")) || 13;
    if (this.term.options.fontFamily === family && this.term.options.fontSize === size) return;
    const font = `${size}px ${family}`;
    const apply = () => {
      if (!this.#sub || family !== (cssVar("--font-mono") || "monospace")) return; // closed, or changed again
      this.term.options.fontFamily = family;
      this.term.options.fontSize = size;
      this.fit();
    };
    if (document.fonts.check(font)) apply();
    else void document.fonts.load(font).then(apply, apply);
  }

  /** Copy with a selection, paste through the browser, and leave the app's own keys alone. */
  #key(e: KeyboardEvent): boolean {
    if (e.type !== "keydown") return true;
    // The app took this one before it got here (the dictation key).
    if (e.defaultPrevented) return false;
    if (APP_KEYS.some((k) => matches(e, k))) return false;
    const copy = matches(e, "Ctrl+Shift+C") || (matches(e, "Ctrl+C") && this.term.hasSelection());
    if (copy) {
      if (this.term.hasSelection()) {
        void navigator.clipboard?.writeText(this.term.getSelection()).catch(() => {});
        this.term.clearSelection();
      }
      e.preventDefault();
      return false;
    }
    // The browser pastes into xterm's own field, which sends it (bracketed when the shell asks).
    if (matches(e, "Ctrl+V") || matches(e, "Ctrl+Shift+V")) return false;
    return true;
  }

  #sync(): void {
    const buf = this.#client.store.getSnapshot().outputs.get(this.#info.outputId);
    if (!buf || buf === this.#lastBuf) return;
    this.#lastBuf = buf;
    if (this.#started && buf.endOffset === this.#end) return;
    if (this.#started && buf.tailOffset <= this.#end && buf.endOffset > this.#end) {
      this.term.write(utf8Suffix(buf.tail, buf.endOffset - this.#end));
    } else if (!this.#started || buf.endOffset !== this.#end) {
      this.term.reset();
      this.#replaying++;
      this.term.write(buf.tail, () => {
        this.#replaying--;
      });
      // The shell had ended before this was read (a reload): the reset took its last line.
      if (this.#ending) this.term.write(this.#ending);
    }
    this.#started = true;
    this.#end = buf.endOffset;
  }

  /** Says once, in the terminal itself, that the shell ended. */
  exited(code: number | undefined): void {
    if (this.#ending) return;
    const why = code === undefined ? "" : ` with code ${code}`;
    this.#ending = `\r\n\x1b[2m[The shell exited${why}.]\x1b[22m\r\n`;
    this.term.write(this.#ending);
    this.term.options.disableStdin = true;
    this.term.options.cursorBlink = false;
  }

  attach(parent: HTMLElement): void {
    if (!this.term.element) {
      this.term.open(parent);
      // quirk: PLATFORM-111
      // Made after xterm's own, so xterm hears first that it's on screen.
      this.#watch = new IntersectionObserver((entries) => {
        this.#shown = entries.at(-1)?.isIntersecting === true;
        this.fit();
      });
      this.#watch.observe(parent.querySelector(".xterm-screen") ?? parent);
    } else if (this.term.element.parentElement !== parent) parent.appendChild(this.term.element);
    this.fit();
  }

  fit(): void {
    const el = this.term.element?.parentElement;
    if (!this.#shown || !el || el.clientWidth === 0 || el.clientHeight === 0) return; // hidden: keep the size
    try {
      this.#fit.fit();
    } catch {
      // Not measurable yet (fonts loading); the next resize fits it.
    }
  }

  retheme(theme: ITheme): void {
    this.term.options.theme = theme;
  }

  dispose(): void {
    window.clearTimeout(this.#resizeTimer);
    this.#watch?.disconnect();
    this.#unlisten();
    this.#sub?.unsubscribe();
    this.#sub = null;
    this.term.dispose();
  }
}

const hosts = new Map<string, TerminalHost>();

export function hostFor(client: MythraClient, info: TerminalInfo): TerminalHost {
  let host = hosts.get(info.id);
  if (!host) {
    host = new TerminalHost(client, info);
    hosts.set(info.id, host);
  }
  return host;
}

export function disposeHost(terminalId: string): void {
  hosts.get(terminalId)?.dispose();
  hosts.delete(terminalId);
}

/** Re-reads the tokens into every terminal (the mode, theme, accent, code font or size changed). */
export function rethemeAll(from: Element): void {
  const theme = themeFrom(from);
  for (const h of hosts.values()) {
    h.retheme(theme);
    h.applyCodeFont();
  }
}

/** Links on buffer row `y` (1-based), found in the whole wrapped line it belongs to. */
function linksOnRow(term: Terminal, y: number, ctx: LinkContext): ILink[] | undefined {
  const buffer = term.buffer.active;
  let first = y - 1;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
  let last = y - 1;
  while (buffer.getLine(last + 1)?.isWrapped) last++;
  const cols = term.cols;
  let text = "";
  for (let r = first; r <= last; r++)
    text += buffer.getLine(r)?.translateToString(r === last) ?? "";
  const rowOf = (i: number) => ({ x: (i % cols) + 1, y: first + Math.floor(i / cols) + 1 });
  const out: ILink[] = [];
  for (const link of findLinks(text, ctx)) {
    const start = rowOf(link.start);
    const end = rowOf(link.end - 1);
    if (start.y > y || end.y < y) continue;
    out.push({
      range: { start, end },
      text: link.text,
      decorations: { pointerCursor: true, underline: true },
      activate: () => void openLink(link).catch(() => {}),
    });
  }
  return out.length ? out : undefined;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function px(v: string): number {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

let paint: CanvasRenderingContext2D | null = null;

/**
 * A token as a colour xterm can parse. Tokens are `light-dark()` and oklch, so the browser resolves
 * them on an element inside `from` (its colour scheme picks the side), then a canvas turns the
 * result into rgba.
 */
function resolveColor(from: Element, token: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(${token})`;
  probe.style.display = "none";
  from.appendChild(probe);
  const css = getComputedStyle(probe).color;
  probe.remove();
  paint ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!paint) return css;
  paint.clearRect(0, 0, 1, 1);
  paint.fillStyle = "#000";
  paint.fillStyle = css;
  paint.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${((a ?? 255) / 255).toFixed(3)})`;
}

/** The terminal's colours, all from tokens (primitives.md › Log and terminal). */
export function themeFrom(from: Element): ITheme {
  const c = (t: string) => resolveColor(from, t);
  const red = c("--ansi-red");
  const green = c("--ansi-green");
  const yellow = c("--ansi-yellow");
  const blue = c("--ansi-blue");
  const magenta = c("--ansi-magenta");
  const cyan = c("--ansi-cyan");
  const dim = c("--text-3");
  const ink = c("--text-1");
  return {
    background: c("--bg-panel"),
    foreground: c("--text-prose"),
    cursor: c("--text-2"),
    cursorAccent: c("--bg-panel"),
    selectionBackground: c("--selection"),
    selectionInactiveBackground: c("--fill-selected"),
    scrollbarSliderBackground: c("--fill-press"),
    scrollbarSliderHoverBackground: c("--line-3"),
    scrollbarSliderActiveBackground: c("--line-3"),
    black: dim,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white: c("--text-2"),
    brightBlack: dim,
    brightRed: red,
    brightGreen: green,
    brightYellow: yellow,
    brightBlue: blue,
    brightMagenta: magenta,
    brightCyan: cyan,
    brightWhite: ink,
  };
}
