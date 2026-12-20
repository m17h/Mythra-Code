// The UI's link detector (timeline command output now, Run and terminal output in M3.13). Each case
// is a way a click could go wrong: sentence punctuation in the target, a UNC path that would make
// Windows sign in to a remote host, a version number or "and/or" taken for a file, a URL's own path
// found again as a file.
import { describe, expect, it } from "vitest";
import { detectTextLinks } from "./links.ts";

/** Each link with the exact text it covers, instead of its offsets. */
const brief = (text: string) =>
  detectTextLinks(text).map(({ start, end, ...l }) => ({ ...l, text: text.slice(start, end) }));

describe("detectTextLinks", () => {
  it("finds dev-server URLs and leaves sentence punctuation out of them", () => {
    expect(
      brief("Local: http://localhost:5173/ and 0.0.0.0:3000. See (https://x.dev/a_(b))."),
    ).toEqual([
      { kind: "url", target: "http://localhost:5173/", text: "http://localhost:5173/" },
      { kind: "url", target: "http://localhost:3000", text: "0.0.0.0:3000" },
      { kind: "url", target: "https://x.dev/a_(b)", text: "https://x.dev/a_(b)" },
    ]);
  });

  it("finds paths with lines in tsc, node and plain forms, as written", () => {
    expect(
      brief("src/app.ts(12,4): error\n  at run (C:\\work\\lib\\run.js:40:7)\nsee ..\\util.ts:7."),
    ).toMatchObject([
      { kind: "file", target: "src/app.ts", line: 12, column: 4, text: "src/app.ts(12,4)" },
      { kind: "file", target: "C:\\work\\lib\\run.js", line: 40, column: 7 },
      { kind: "file", target: "..\\util.ts", line: 7, text: "..\\util.ts:7" },
    ]);
  });

  it("never links UNC paths, drive-relative paths, versions or plain words", () => {
    const text =
      "\\\\server\\share\\secret.txt C:relative.txt v1.2.3 e.g. and/or Node.js //cdn/x.js";
    expect(detectTextLinks(text)).toEqual([]);
  });

  it("doesn't find a URL's path a second time as a file", () => {
    expect(brief("open https://example.com/docs/readme.md now")).toEqual([
      {
        kind: "url",
        target: "https://example.com/docs/readme.md",
        text: "https://example.com/docs/readme.md",
      },
    ]);
  });
});
