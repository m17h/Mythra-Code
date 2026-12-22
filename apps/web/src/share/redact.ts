// What a shared page leaves out of the text: anything that looks like a key, a token or a password,
// and, unless the user turns it off, the name of their home folder. The key shapes are the ones the
// fixture recorder scrubs (provider-kit's recorder.ts, which the web app can't import), and more.
// It's a net, not a promise: the dialog asks the user to look the page over too.

/** Safe wherever it lands: in prose, in JSON, and in a Mermaid label. */
export const REMOVED = "‹removed›";

const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // OpenAI, Anthropic, OpenRouter; Stripe; GitHub; GitLab; Slack; npm; Hugging Face; Google; AWS
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b[srp]k_(?:live|test)_[A-Za-z0-9]{10,}/g,
  /\bwhsec_[A-Za-z0-9+/=]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bhf_[A-Za-z0-9]{24,}/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /(?<=\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  // The password in https://name:password@host
  /(?<=:\/\/[^\s/:@]+:)[^\s/@]+(?=@)/g,
  // API_KEY=…, "client_secret": "…": a value of its own with a digit in it, never a call or a variable
  /(?<=(?:api[_-]?key|secret|token|passw(?:or)?d|credentials?)[A-Za-z0-9_-]{0,20}["']?\s*[:=]\s*["']?)(?=[A-Za-z_+/=-]*\d)[A-Za-z0-9_+/=-]{12,}(?![\w.(+/=-])/gi,
];

/**
 * A home folder, however it's written: C:\Users\name, C:\\Users\\name (JSON), C:/Users/name,
 * /c/Users/name, /home/name. A name with spaces counts when the path goes on after it.
 */
const HOME = [
  /(?<![A-Za-z])[A-Za-z]:([\\/]{1,2})Users\1(?:[^\\/\s"'`<>|:*?]+(?: [^\\/\s"'`<>|:*?]+){1,3}(?=\1)|[^\\/\s"'`<>|:*?,;)\]]+)/gi,
  /(?<![\w.~-])(?:\/[a-z])?\/(?:Users|home)\/[^\\/\s"'`<>|:*?,;)\]]+/g,
  // How Claude Code names a project's folder: C--Users-name-…
  /\b[A-Za-z]--Users-[A-Za-z0-9_]+/g,
];

export interface Cut {
  start: number;
  end: number;
  put: string;
  secret: boolean;
}

/** What to replace in `text`, in order, never overlapping. */
export function findCuts(text: string, home: boolean): Cut[] {
  const all: Cut[] = [];
  const add = (patterns: readonly RegExp[], put: string, secret: boolean) => {
    for (const re of patterns)
      for (const m of text.matchAll(re))
        if (m[0]) all.push({ start: m.index, end: m.index + m[0].length, put, secret });
  };
  add(SECRETS, REMOVED, true);
  if (home) add(HOME, "~", false);
  all.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Cut[] = [];
  for (const cut of all) {
    const last = out.at(-1);
    if (!last || cut.start >= last.end) out.push(cut);
    else if (cut.secret) {
      // Two shapes of one secret: take out all of it, once.
      last.end = Math.max(last.end, cut.end);
      last.put = REMOVED;
      last.secret = true;
    }
  }
  return out;
}

/** A file inside a page. Its letters mean nothing, and taking any out would break the picture. */
const FILE = /(data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+)/;

export function redact(text: string, home: boolean): { text: string; secrets: number } {
  let secrets = 0;
  const clean = text.split(FILE).map((part, i) => {
    if (i % 2) return part;
    const done = redactPart(part, home);
    secrets += done.secrets;
    return done.text;
  });
  return { text: clean.join(""), secrets };
}

function redactPart(text: string, home: boolean): { text: string; secrets: number } {
  let out = "";
  let at = 0;
  let secrets = 0;
  for (const cut of findCuts(text, home)) {
    out += text.slice(at, cut.start) + cut.put;
    at = cut.end;
    if (cut.secret) secrets++;
  }
  return { text: out + text.slice(at), secrets };
}

/** Elements that end a word. A log's lines (`data-share="line"`) are the exception: their spans are colours. */
const APART = new Set(
  "ADDRESS ARTICLE BLOCKQUOTE BR DD CODE DETAILS DIV DL DT FIGCAPTION FIGURE FOOTER H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN OL P PRE SECTION SPAN SUMMARY TABLE TD TH TR UL".split(
    " ",
  ),
);
const ATTRIBUTES = ["title", "alt", "aria-label", "href", "data-url"];

/**
 * Redacts a page's text and the attributes that repeat it. Reads the text as a person does, across
 * the elements inside a line and the lines of a log, so a key in two colours or a private key's many
 * lines are still found. Returns how many secrets it took out.
 */
export function redactTree(root: Element, home: boolean): number {
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  const read = (el: Element, line: boolean) => {
    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        nodes.push({ node: child as Text, start: text.length });
        text += (child as Text).data;
      } else if (child.nodeType === 1) {
        const apart = !line && APART.has((child as Element).tagName);
        if (apart) text += "\n";
        read(child as Element, line || (child as Element).getAttribute("data-share") === "line");
        if (apart) text += "\n";
      }
    }
  };
  read(root, false);

  const cuts = findCuts(text, home);
  const secrets = cuts.filter((c) => c.secret).length;
  // Backwards, so what comes before a cut keeps its place.
  let n = nodes.length - 1;
  for (const cut of cuts.reverse()) {
    while (n > 0 && (nodes[n]?.start ?? 0) >= cut.end) n--;
    for (let i = n; i >= 0; i--) {
      const at = nodes[i];
      if (!at) break;
      const from = Math.max(cut.start - at.start, 0);
      const to = cut.end - at.start;
      const first = at.start <= cut.start;
      const { data } = at.node;
      at.node.data = data.slice(0, from) + (first ? cut.put : "") + data.slice(to);
      if (first) break;
    }
  }

  let hidden = 0;
  for (const el of [root, ...root.querySelectorAll("*")]) {
    for (const name of ATTRIBUTES) {
      const value = el.getAttribute(name);
      if (!value) continue;
      const clean = redact(value, home);
      if (clean.text !== value) el.setAttribute(name, clean.text);
      hidden += clean.secrets;
    }
  }
  // An attribute mostly repeats the text beside it, so it only counts when no text did.
  return secrets || hidden;
}
