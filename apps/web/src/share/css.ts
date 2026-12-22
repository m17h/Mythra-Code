// The app's own stylesheets, cut down to what a page uses. They're read as text, not from the CSSOM,
// which writes a shorthand with a variable in it back as empty longhands. Rules that match nothing
// on the page go, and so do animations; bundled fonts the page uses go in as data, whichever ones
// the app has (styles/fonts.css).

export interface Rule {
  /** A selector, an at-rule's head, or a whole statement (`@layer a, b`). */
  head: string;
  /** What's between the braces; null for a statement. */
  body: string | null;
}

/** Splits CSS into its top-level rules. */
export function parseCss(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  let from = 0;
  let open = -1;
  let depth = 0;
  let parens = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
    } else if (c === "(") parens++;
    else if (c === ")") parens = Math.max(0, parens - 1);
    else if (parens) continue;
    else if (c === "{") {
      if (depth++ === 0) open = i;
    } else if (c === "}") {
      if (depth > 0 && --depth === 0) {
        out.push({ head: text.slice(from, open).trim(), body: text.slice(open + 1, i).trim() });
        from = i + 1;
      }
    } else if (c === ";" && depth === 0) {
      const head = text.slice(from, i).trim();
      if (head) out.push({ head, body: null });
      from = i + 1;
    }
  }
  return out;
}

/** A selector list's selectors: split at the commas that aren't inside brackets. */
function selectors(head: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < head.length; i++) {
    const c = head[i];
    if (c === "\\") i++;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(head.slice(from, i));
      from = i + 1;
    }
  }
  out.push(head.slice(from));
  return out;
}

/** Whether a rule can apply to the page: its selector without states (a fold may open) and pseudo-elements. */
function used(head: string, page: Document): boolean {
  return selectors(head).some((s) => {
    const plain = s
      .replace(/::[\w-]+(?:\([^)]*\))?/g, "")
      .replace(/:(?:hover|focus-visible|focus-within|focus|active|visited|link)\b/g, "")
      .replace(/:not\(\s*\)|\[open\]/g, "")
      .trim();
    if (!plain || /[>+~]$/.test(plain)) return true;
    try {
      return page.querySelector(plain) !== null;
    } catch {
      return true; // a selector this can't read may still matter
    }
  });
}

/** A bundled face: its family, and the rule with its file still outside. */
export interface Face {
  family: string;
  body: string;
  /** Where relative addresses in it start. */
  base: string;
}

export interface Sheet {
  css: string;
  base: string;
}

export function cutCss(sheets: readonly Sheet[], page: Document): { css: string; faces: Face[] } {
  const faces: Face[] = [];
  const properties = new Map<string, string>();
  const cut = (rules: readonly Rule[], base: string): string => {
    let out = "";
    for (const { head, body } of rules) {
      const at = /^@([\w-]+)/.exec(head)?.[1]?.toLowerCase();
      if (body === null) {
        if (at === "layer") out += `${head};`;
      } else if (!at) {
        if (used(head, page)) out += `${head}{${body}}`;
      } else if (at === "font-face") {
        const family = /font-family\s*:\s*(["']?)([^"';]+)\1/i.exec(body)?.[2]?.trim();
        if (family) faces.push({ family, body, base });
      } else if (at === "property") {
        properties.set(head.replace(/^@property\s+/i, ""), `${head}{${body}}`);
      } else if (at === "media" || at === "supports" || at === "layer" || at === "container") {
        const inside = cut(parseCss(body), base);
        if (inside) out += `${head}{${inside}}`;
      }
      // Anything else (keyframes) moves things, and the page stands still.
    }
    return out;
  };
  let css = sheets.map((s) => cut(parseCss(s.css), s.base)).join("\n");
  for (const [name, rule] of properties) if (css.includes(name)) css += rule;
  return { css: css.replace(/\s*\n\s*/g, " "), faces };
}

/** The app's stylesheets as they are now: files in a build, `<style>` elements from Vite. */
export async function appSheets(): Promise<Sheet[]> {
  const own = [...document.styleSheets].filter(
    (s) => !s.href || new URL(s.href).origin === location.origin,
  );
  return Promise.all(
    own.map(async (s) => {
      if (!s.href) return { css: s.ownerNode?.textContent ?? "", base: document.baseURI };
      const res = await fetch(s.href);
      if (!res.ok) throw new Error("The app's styles couldn't be read.");
      return { css: await res.text(), base: s.href };
    }),
  );
}

const familiesOf = (stack: string) =>
  selectors(stack).map((f) => f.trim().replace(/^(["'])(.*)\1$/, "$2"));

/** Characters some bundled fonts lack and the stand-ins have (theme/fonts.ts). */
const UNCOMMON = /[\u0250-\u1fff\u2070-\u209f\u2100-\u2121\u2123-\u23ff\u2500-\u25ff]/;

/**
 * The bundled families the text under `root` asks for: in each font stack, the first one there's a
 * face for. A system font named before it isn't in the file: whoever has it sees it, and everyone
 * else gets the bundled one. `spares` are the next ones, where the text has characters the first may
 * lack (arrows, Greek, box drawing), so those don't fall to the reader's own fonts.
 */
export function usedFamilies(
  root: Element,
  faces: readonly Face[],
): { families: Set<string>; spares: Set<string> } {
  const have = new Set(faces.map((f) => f.family));
  const stacks = new Map<string, boolean>();
  for (const el of [root, ...root.querySelectorAll("*")]) {
    const text = [...el.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : "")).join("");
    if (!text.trim()) continue;
    const stack = getComputedStyle(el).fontFamily;
    stacks.set(stack, stacks.get(stack) || UNCOMMON.test(text));
  }
  const families = new Set<string>();
  const spares = new Set<string>();
  for (const [stack, uncommon] of stacks) {
    const [first, spare] = familiesOf(stack).filter((f) => have.has(f));
    if (first) families.add(first);
    if (spare && uncommon) spares.add(spare);
  }
  return { families, spares };
}

/** Whether a face's `unicode-range` has any of these characters; a face without one has them all. */
function covers(body: string, chars: ReadonlySet<number>): boolean {
  const ranges = /unicode-range\s*:\s*([^;]+)/i.exec(body)?.[1]?.split(",");
  if (!ranges) return true;
  return ranges.some((r) => {
    const m = /U\+([\da-f?]+)(?:-([\da-f]+))?/i.exec(r);
    if (!m?.[1]) return true;
    const lo = Number.parseInt(m[1].replace(/\?/g, "0"), 16);
    const hi = Number.parseInt(m[2] ?? m[1].replace(/\?/g, "f"), 16);
    for (const c of chars) if (c >= lo && c <= hi) return true;
    return false;
  });
}

const URL_IN = /url\(\s*(["']?)([^"')]+)\1\s*\)/i;

/** `@font-face` rules with their files inside; of a spare, only the upright ones. A face whose file can't be read is left out. */
export async function embedFaces(
  faces: readonly Face[],
  { families, spares }: { families: ReadonlySet<string>; spares: ReadonlySet<string> },
  text: string,
): Promise<string> {
  const chars = new Set([...text].map((c) => c.codePointAt(0) ?? 0));
  const wanted = faces.filter(
    (f) =>
      (families.has(f.family) ||
        (spares.has(f.family) && !/font-style\s*:\s*italic/i.test(f.body))) &&
      covers(f.body, chars),
  );
  const rules = await Promise.all(
    wanted.map(async ({ body, base }) => {
      const url = URL_IN.exec(/src\s*:\s*([\s\S]+)/i.exec(body)?.[1] ?? "")?.[2];
      if (!url) return "";
      const data = url.startsWith("data:") ? url : await fontData(new URL(url, base));
      const rest = body
        .replace(/src\s*:\s*(?:url\([^)]*\)|[^;])+;?/i, "")
        .replace(/\s*\n\s*/g, " ");
      return data ? `@font-face{${rest.replace(/;?\s*$/, ";")}src:url("${data}")}` : "";
    }),
  );
  return rules.join("");
}

async function fontData(url: URL): Promise<string | null> {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const type = /\.(woff2?|ttf|otf)(?:$|\?)/i.exec(url.pathname)?.[1]?.toLowerCase() ?? "woff2";
  return `data:font/${type};base64,${btoa(bin)}`;
}
