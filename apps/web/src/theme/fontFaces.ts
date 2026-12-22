// The app's bundled fonts as CSS with no outside files: @font-face rules whose sources are data:
// URLs, for a document that can't load the app's own files. A visual's sandboxed frame is one
// (visuals/fonts.ts); so is a page saved to be opened somewhere else. The faces are read from
// styles/fonts.css, so there is one list of them, and each file is read once.
import css from "../styles/fonts.css?raw";
import { FONTS, type FontId, SPARE_FONTS } from "./fonts.ts";

const FILES = import.meta.glob<string>("../fonts/**/*.woff2", {
  query: "?url",
  import: "default",
  eager: true,
});

const FACES = (css.match(/@font-face\s*\{[^}]*\}/g) ?? []).map((rule) => ({
  rule,
  family: /font-family:\s*"([^"]+)"/.exec(rule)?.[1] ?? "",
  italic: /font-style:\s*italic/.test(rule),
  file: /url\("([^"]+)"\)/.exec(rule)?.[1] ?? "",
}));

const read = new Map<string, Promise<string>>();

/** A font file as a data: URL. */
function dataUrl(file: string): Promise<string> {
  const known = read.get(file);
  if (known) return known;
  const loading = (async () => {
    const url = FILES[file];
    if (!url) throw new Error(`No bundled font file ${file}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Couldn't read ${file} (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:font/woff2;base64,${btoa(binary)}`;
  })();
  read.set(file, loading);
  loading.catch(() => read.delete(file)); // a failed read can be tried again
  return loading;
}

/**
 * The @font-face rules for these fonts, plus the upright faces of the two that stand in for
 * characters a font lacks, so every name `fontStack` gives resolves to an embedded font.
 */
export async function embeddedFontFaces(ids: Iterable<FontId>): Promise<string> {
  const chosen = new Set<string>([...ids].map((id) => FONTS[id].label));
  const faces = FACES.filter(
    (f) => chosen.has(f.family) || (!f.italic && SPARE_FONTS.includes(f.family)),
  );
  const rules = await Promise.all(
    faces.map(async (f) => f.rule.replace(f.file, await dataUrl(f.file))),
  );
  return rules.join("\n");
}
