// Which text is a web link, where it leads, and when it says it leads somewhere else. The same
// rules as for command output (packages/exec/src/links.ts): http and https, and a local server's
// bare `localhost:3000`, which opens as http.

const URL_START = /^https?:\/\/[^\s<>"'`]+/i;
const LOCAL_START =
  /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?!\w|\.\w)(?:\/[^\s"'`<>\\^{|}]*)?/i;

/** Without the sentence's own punctuation at the end. */
export function trimUrl(url: string): string {
  let u = url;
  while (/[.,;:!?'")\]*]$/.test(u)) {
    const last = u.at(-1) as string;
    if (last === ")" && u.split("(").length >= u.split(")").length) break;
    if (last === "]" && u.split("[").length >= u.split("]").length) break;
    u = u.slice(0, -1);
  }
  return u;
}

/** Where `target` leads, or null when it's no web address: only http and https are. */
export function webUrl(target: string): string | null {
  const local = LOCAL_START.exec(target)?.[0] === target;
  if (!local && URL_START.exec(target)?.[0] !== target) return null;
  // Servers that listen everywhere say 0.0.0.0, which browsers don't open.
  const full = (local ? `http://${target}` : target).replace(
    /^(https?:\/\/)(?:0\.0\.0\.0|\[::\])(?=[:/]|$)/i,
    "$1localhost",
  );
  return hostOf(full) ? full : null;
}

/** The web address `text` starts with, as it stands there; null when there's none. */
export function bareUrl(text: string, before: string): { text: string; url: string } | null {
  if (/[\w./:@-]/.test(before)) return null;
  const m = URL_START.exec(text) ?? LOCAL_START.exec(text);
  const shown = m && trimUrl(m[0]);
  const url = shown ? webUrl(shown) : null;
  return shown && url ? { text: shown, url } : null;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/\.$/, "") || null;
  } catch {
    return null;
  }
}

/** The address as browsers read it: a lookalike host shows its real letters (`xn--…`). */
export function realUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === "/" && !u.search && !u.hash ? u.origin : u.href;
  } catch {
    return url;
  }
}

const NAMES_A_HOST =
  /(https?:\/\/)?(?:[^\s/@]*@)?((?:[\p{L}\p{N}-]+\.)+\p{L}{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3})(?![\p{L}\p{N}-])/giu;
/** `README.md` and `Node.js` are names, not sites. */
const FILE_LIKE =
  /\.(?:[cm]?[jt]sx?|json|mdx?|txt|html?|css|ya?ml|toml|lock|py|rs|go|rb|php|java|cs|cpp|hpp|sh|ps1|sql|vue|svelte|xml|csv|log|ini|env|png|jpe?g|svg|gif|pdf|zip|exe|net|io)$/i;
const LOOPBACK = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])$/;

const same = (a: string, b: string) =>
  a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`) || (LOOPBACK.test(a) && LOOPBACK.test(b));

/**
 * True when the link's words name one site and it leads to another (`[github.com](https://evil.dev)`),
 * or its address dresses up as one (`https://github.com@evil.dev`). Words that name no site
 * don't mislead about one: the address shows on hover.
 */
export function leadsElsewhere(label: string, url: string): boolean {
  const host = hostOf(url);
  if (!host) return true;
  const { username, password } = new URL(url);
  if (username || password) return true;
  for (const m of label.replace(/<\/?(?:u|mark)>|[*`~\\]/gi, "").matchAll(NAMES_A_HOST)) {
    const name = m[2] ?? "";
    // "socket.io" and "ASP.NET" are products as often as sites: only a scheme makes them one.
    if (!m[1] && FILE_LIKE.test(name)) continue;
    const said = hostOf(`http://${name}`);
    if (said && !same(said, host)) return true;
  }
  return false;
}
