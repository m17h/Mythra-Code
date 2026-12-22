// Where a link in an agent's page may go. The page can only ask (prelude.ts); the app decides here,
// shows the user the whole address, and the engine checks again before it opens anything
// (`host.openUrl`, `host.reveal`). Only web links and files: never another scheme, never a UNC path.

export type PageLink =
  | { kind: "web"; url: string; host: string }
  /** A path as the page wrote it: the engine says whether it's a file of this thread. */
  | { kind: "file"; path: string };

/** As long as the engine opens (host-open.ts); a longer one is refused, never cut short. */
export const LINK_MAX = 2_048;

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function readPageLink(raw: string): PageLink | null {
  const text = raw.trim();
  if (!text || text.length > LINK_MAX || /\p{Cc}/u.test(text)) return null;
  const drive = /^[a-z]:[\\/]/i.test(text);
  const scheme = drive ? undefined : /^([a-z][a-z\d+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https" || text.startsWith("//")) {
    const url = URL.parse(text.startsWith("//") ? `https:${text}` : text);
    // A name before the host (https://google.com@evil.example) is only there to be misread.
    if (!url?.hostname || url.username || url.password || url.href.length > LINK_MAX) return null;
    return { kind: "web", url: url.href, host: url.host };
  }
  let path = text;
  if (scheme === "file") {
    const url = URL.parse(text);
    if (!url || url.host) return null; // a host is a network share
    path = url.pathname.replace(/^\/(?=[a-z]:\/)/i, "");
  } else if (scheme) return null;
  else path = path.replace(/[?#].*$/, "");
  path = decode(path);
  if (!path || /^[\\/]{2}/.test(path) || /\p{Cc}/u.test(path)) return null;
  return { kind: "file", path };
}

/** Between one question and the next, however it was answered. */
const GAP_MS = 1_000;
/** This many refusals in a row, and the page isn't heard for a while. */
const REFUSALS = 3;
const QUIET_MS = 60_000;

/** One question at a time in the whole app, and a page that keeps asking is left unheard. */
export class LinkGate {
  #open = false;
  #next = 0;
  readonly #refused = new Map<string, { times: number; until: number }>();

  /** True when `page` may ask now; the question is then open until `answered`. */
  ask(page: string, now = Date.now()): boolean {
    if (this.#open || now < this.#next || now < (this.#refused.get(page)?.until ?? 0)) return false;
    this.#open = true;
    return true;
  }

  answered(page: string, yes: boolean, now = Date.now()): void {
    this.#open = false;
    this.#next = now + GAP_MS;
    if (yes) {
      this.#refused.delete(page);
      return;
    }
    const times = (this.#refused.get(page)?.times ?? 0) + 1;
    const quiet = times >= REFUSALS;
    this.#refused.set(page, { times: quiet ? 0 : times, until: quiet ? now + QUIET_MS : 0 });
  }
}
