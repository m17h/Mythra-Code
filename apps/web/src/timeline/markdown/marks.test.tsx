// @vitest-environment happy-dom
// Emphasis, underline and highlight in a reply. The bugs these guard: names, globs and code turned into
// emphasis; marks inside one another that leave stray asterisks; a tag that reaches the page as HTML;
// and a mark that shows its `**` or `<mark>` while the reply is still being written.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderInline } from "./inline.tsx";
import { Markdown } from "./Markdown.tsx";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

function draw(ui: ReactNode): string {
  act(() => root.render(ui));
  return host.innerHTML.replace(/<code[^>]*>/g, "<code>");
}
const html = (s: string, tail = false) => draw(renderInline(s, () => {}, "i", tail));
const reply = (text: string) =>
  draw(<Markdown text={text} itemKey="i" openUrl={() => {}} streaming />);

it.each([
  [
    "**a** *b* __c__ _d_ ~~e~~",
    "<strong>a</strong> <em>b</em> <strong>c</strong> <em>d</em> <del>e</del>",
  ],
  ["***both***", "<em><strong>both</strong></em>"],
  ["***a** b*", "<em><strong>a</strong> b</em>"],
  ["***a* b**", "<strong><em>a</em> b</strong>"],
  ["**a *b***", "<strong>a <em>b</em></strong>"],
  ["*a **b***", "<em>a <strong>b</strong></em>"],
  ["snake_case_name and größe_max_", "snake_case_name and größe_max_"],
  ["_snake_case_ here", "<em>snake_case</em> here"],
  ["src/*.ts, **/*.js and packages/*/src", "src/*.ts, **/*.js and packages/*/src"],
  ["**.env** and **/usage**", "<strong>.env</strong> and <strong>/usage</strong>"],
  ["2 * 3 * 4 ** 5", "2 * 3 * 4 ** 5"],
  ["<u>a</u> <mark>b **c**</mark>", "<u>a</u> <mark>b <strong>c</strong></mark>"],
  ["**<mark>a</mark>**", "<strong><mark>a</mark></strong>"],
  ["<mark>\\*a\\*</mark>", "<mark>*a*</mark>"],
])("%s", (text, shown) => {
  expect(html(text)).toBe(shown);
});

it("leaves code alone, and never closes a mark inside it", () => {
  expect(html("`<mark>a</mark> **b**`")).toBe("<code>&lt;mark&gt;a&lt;/mark&gt; **b**</code>");
  expect(html("**a `b** c` d**")).toBe("<strong>a <code>b** c</code> d</strong>");
  expect(html("<mark>a `</mark>` b</mark>")).toBe("<mark>a <code>&lt;/mark&gt;</code> b</mark>");
  expect(reply("```html\n<mark>a **b")).not.toMatch(/<mark|<strong/);
});

it("shows every other tag as the text it is", () => {
  for (const text of [
    '<mark onclick="x()">a</mark>',
    "<u style='x'>a</u>",
    "<script>a</script>",
    "<b>a</b>",
    "<img src=x onerror=x()>",
    "the <mark> tag, closed by </mark>",
    "<mark></mark>",
    "never <mark>closed",
  ])
    expect(html(text), text).not.toMatch(/<(?!\/?code>)/);
  expect(html("<mark><img src=x onerror=x()></mark>")).toBe(
    "<mark>&lt;img src=x onerror=x()&gt;</mark>",
  );
});

describe("while a reply is still being written", () => {
  it.each([
    ["see <mark>the key", "see <mark>the key</mark>"],
    ["**Note: <u>the key", "<strong>Note: <u>the key</u></strong>"],
    ["***both of", "<em><strong>both of</strong></em>"],
    ["match src/*.ts and **/*.js or", "match src/*.ts and **/*.js or"],
    ["the <mark> tag", "the &lt;mark&gt; tag"],
    ["`<mark>a</mark> **b** c", "`&lt;mark&gt;a&lt;/mark&gt; **b** c"],
  ])("%s", (text, shown) => {
    expect(html(text, true)).toBe(shown);
  });

  it("draws an open mark only at the very end", () => {
    expect(reply("- <mark>a\n- **b c")).toMatch(/&lt;mark&gt;a.*<strong>b c<\/strong>/);
    expect(reply("**a b\n\nc")).not.toContain("<strong>");
  });
});
