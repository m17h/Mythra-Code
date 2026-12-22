// @vitest-environment happy-dom
// A shared page goes to other people: a key that slips through here is a key given away. The fakes are
// put together at run time, so no scanner takes this file for a leak.
import { expect, it } from "vitest";
import { REMOVED, redact, redactTree } from "./redact.ts";

const tail = "abcdEFGH1234567890abcdEFGH1234567890";
const KEYS = [
  `sk-${`proj-${tail}`}`,
  `sk-${`ant-api03-${tail}`}`,
  `gh${`p_${tail}`}`,
  `AKIA${"ABCDEFGH12345678"}`,
  `xox${`b-${tail}`}`,
];

it("takes out keys and passwords, and leaves ordinary code alone", () => {
  for (const key of KEYS)
    expect(redact(`use ${key}, then`, true)).toEqual({ text: `use ${REMOVED}, then`, secrets: 1 });
  expect(redact(`DB_PASSWORD="${"hunter2hunter2"}"`, true).text).toBe(`DB_PASSWORD="${REMOVED}"`);
  expect(redact(`https://me:${"pa55"}@host/x`, true).text).toBe(`https://me:${REMOVED}@host/x`);
  const code = "const token = readToken(env1.SECRET_NAME); // the task-runner's max_tokens: 4096";
  expect(redact(code, true)).toEqual({ text: code, secrets: 0 });
});

it("writes a home folder as ~, however the path is written, unless it's turned off", () => {
  const paths = String.raw`C:\Users\Jane Doe\a.ts "C:\\Users\\jane\\b.ts" /home/jane/c.ts /Users/jane`;
  expect(redact(paths, true).text).toBe(String.raw`~\a.ts "~\\b.ts" ~/c.ts ~`);
  expect(redact(paths, false).text).toBe(paths);
});

it("finds a key a log shows in two colors, and the attributes that repeat it", () => {
  const key = KEYS[0] ?? "";
  const root = document.createElement("div");
  root.innerHTML = `<p title="${key}">a</p><div data-share="line"><span>${key.slice(0, 12)}</span><span>${key.slice(12)}</span></div>`;
  expect(redactTree(root, true)).toBe(1);
  expect(root.textContent).toBe(`a${REMOVED}`);
  expect(root.innerHTML).not.toContain(tail);
});
