// The saved file: the drawn rows with everything that needs the app taken off (its buttons, its
// frames, its scripts), the styles they use, and a policy that lets the page load nothing. Folded
// rows become <details>, so they still open without a script.
import { applyAppearance, type Mode } from "../theme/appearance.ts";
import { getAppearance } from "../theme/persist.ts";
import { appSheets, cutCss, embedFaces, usedFamilies } from "./css.ts";
import { redact, redactTree } from "./redact.ts";

const POLICY =
  "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/** Attributes that only mean something to the running app. */
const APP_ONLY =
  /^(?:on.*|tabindex|role|draggable|download|aria-(?:expanded|haspopup|live|busy|pressed|controls)|data-(?:share|url|doc|tip.*|kbd|truncate|visual|arow|record-agents|came|open))$/;

/** A copy of `el` as another element, with its attributes and children. */
function as(tag: string, el: Element): HTMLElement {
  const out = el.ownerDocument.createElement(tag);
  for (const { name, value } of el.attributes)
    if (name !== "type" && name !== "disabled") out.setAttribute(name, value);
  out.append(...el.childNodes);
  return out;
}

/** Folded parts, as the rows mark them: `data-share="fold"` right after the button that opens it. */
function fold(root: Element) {
  // The inner ones first: a command's output is inside its work log.
  for (const body of [...root.querySelectorAll('[data-share="fold"]')].reverse()) {
    const head = body.previousElementSibling;
    const button = head?.matches("button") ? head : head?.querySelector("button[aria-expanded]");
    if (!head || !button) continue;
    const details = root.ownerDocument.createElement("details");
    head.replaceWith(details);
    details.append(as("summary", button), body);
  }
}

/** Turns drawn rows into markup that stands on its own. Changes `root`. */
export function makeStatic(root: Element): void {
  for (const el of root.querySelectorAll('[data-share="skip"], script, style, link')) el.remove();
  fold(root);
  for (const frame of root.querySelectorAll("iframe")) {
    const doc = frame.getAttribute("data-doc");
    if (doc === null) frame.remove();
    else frame.setAttribute("srcdoc", doc);
  }
  for (const button of root.querySelectorAll("button")) {
    // A button that's only an icon is a control. One with words is a row, or a name in a sentence.
    if (!button.textContent?.trim()) button.remove();
    else button.replaceWith(as(button.hasAttribute("data-url") ? "a" : "span", button));
  }
  for (const a of root.querySelectorAll("a")) {
    const url = a.getAttribute("data-url") ?? a.getAttribute("href") ?? "";
    if (!a.textContent?.trim()) a.remove();
    else if (!/^https?:\/\//i.test(url)) a.replaceWith(as("span", a));
    else {
      a.setAttribute("href", url);
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noreferrer noopener");
    }
  }
  for (const el of root.querySelectorAll("span[href]")) el.removeAttribute("href");
}

function strip(root: Element) {
  for (const el of [root, ...root.querySelectorAll("*")])
    for (const { name } of [...el.attributes]) if (APP_ONLY.test(name)) el.removeAttribute(name);
}

export interface Page {
  html: string;
  title: string;
  secrets: number;
}

/**
 * The file for the rows drawn in `drawn`, which stays as it is.
 * @param drawn Still in the app's document, so its fonts can be read.
 */
export async function makePage(
  drawn: HTMLElement,
  o: { title: string; mode: Mode; hideHome: boolean },
): Promise<Page> {
  const title = redact(o.title, o.hideHome).text;
  const doc = document.implementation.createHTMLDocument(title);
  const html = doc.documentElement;
  html.lang = "en";
  applyAppearance({ ...getAppearance(), mode: o.mode, motion: "reduced" }, html);
  for (const child of drawn.children) doc.body.append(doc.importNode(child, true));
  makeStatic(doc.body);
  const secrets = redactTree(doc.body, o.hideHome);
  strip(doc.body);

  const { css, faces } = cutCss(await appSheets(), doc);
  const fonts = await embedFaces(faces, usedFamilies(drawn, faces), doc.body.textContent ?? "");

  const meta = (attrs: Record<string, string>) => {
    const el = doc.createElement("meta");
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    return el;
  };
  const style = doc.createElement("style");
  style.textContent = (fonts + css).replace(/<\/(?=style)/gi, "<\\/");
  doc.head.prepend(
    meta({ charset: "utf-8" }),
    meta({ "http-equiv": "Content-Security-Policy", content: POLICY }),
    meta({ name: "viewport", content: "width=device-width, initial-scale=1" }),
    meta({ name: "generator", content: "Mythra Code" }),
  );
  doc.head.append(style);
  return { html: `<!doctype html>\n${html.outerHTML}\n`, title, secrets };
}
