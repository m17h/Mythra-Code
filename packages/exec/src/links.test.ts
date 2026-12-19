import { describe, expect, it } from "vitest";
import { detectLinks, type LinkContext, LinkDetector, type LinkSpan } from "./links.ts";

const win: LinkContext = { cwd: "C:\\work\\proj", platform: "win32" };
const posix: LinkContext = { cwd: "/work/proj", platform: "posix", homeDir: "/home/me" };

const brief = (spans: LinkSpan[]) =>
  spans.map(({ kind, text, target, line, column }) => ({ kind, text, target, line, column }));

/** The raw slice each span covers, to prove offsets/lengths point at the right bytes. */
const slices = (raw: string, spans: LinkSpan[]) =>
  spans.map((s) => raw.slice(s.offset, s.offset + s.length));

describe("detectLinks", () => {
  it("finds dev-server URLs through colour codes, and ignores sentence punctuation", () => {
    const raw =
      "  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n" +
      "Listening on 0.0.0.0:3000. See (https://example.com/a_(b)).\n" +
      "\x1b]0;title with http://not.a.link\x07ready at 127.0.0.1:8080/api\n";
    const spans = detectLinks(raw, posix);
    expect(brief(spans)).toEqual([
      { kind: "url", text: "http://localhost:5173/", target: "http://localhost:5173/" },
      { kind: "url", text: "0.0.0.0:3000", target: "http://localhost:3000" },
      { kind: "url", text: "https://example.com/a_(b)", target: "https://example.com/a_(b)" },
      { kind: "url", text: "127.0.0.1:8080/api", target: "http://127.0.0.1:8080/api" },
    ]);
    // The first span includes the bold codes inside the link, raw.
    expect(slices(raw, spans)[0]).toBe("http://localhost:\x1b[1m5173\x1b[22m/");
  });

  it("finds Windows paths with line and column in tsc, node and plain forms", () => {
    const raw = [
      "src/app.ts(12,4): error TS2322: nope",
      "    at run (C:\\work\\proj\\lib\\run.js:40:7)",
      "    at file:///C:/work/proj/lib/x%20y.mjs:3:9",
      "wrote D:/out/build.log.",
      "see ..\\shared\\util.ts:7 and .\\README.md",
      "\\\\server\\share\\secret.txt C:relative.txt C:\\ version 1.2.3 e.g. and/or Node.js",
    ].join("\r\n");
    expect(brief(detectLinks(raw, win))).toEqual([
      {
        kind: "file",
        text: "src/app.ts(12,4)",
        target: "C:\\work\\proj\\src\\app.ts",
        line: 12,
        column: 4,
      },
      {
        kind: "file",
        text: "C:\\work\\proj\\lib\\run.js:40:7",
        target: "C:\\work\\proj\\lib\\run.js",
        line: 40,
        column: 7,
      },
      {
        kind: "file",
        text: "file:///C:/work/proj/lib/x%20y.mjs:3:9",
        target: "C:\\work\\proj\\lib\\x y.mjs",
        line: 3,
        column: 9,
      },
      {
        kind: "file",
        text: "D:/out/build.log",
        target: "D:\\out\\build.log",
        line: undefined,
        column: undefined,
      },
      {
        kind: "file",
        text: "..\\shared\\util.ts:7",
        target: "C:\\work\\shared\\util.ts",
        line: 7,
        column: undefined,
      },
      {
        kind: "file",
        text: ".\\README.md",
        target: "C:\\work\\proj\\README.md",
        line: undefined,
        column: undefined,
      },
    ]);
  });

  it("finds POSIX absolute, home and relative paths", () => {
    const raw = "/work/proj/src/a.ts:3:1 ~/notes/todo.md src/b.rs:9 lib/ /usr";
    expect(brief(detectLinks(raw, posix)).map((l) => [l.text, l.target, l.line])).toEqual([
      ["/work/proj/src/a.ts:3:1", "/work/proj/src/a.ts", 3],
      ["~/notes/todo.md", "/home/me/notes/todo.md", undefined],
      ["src/b.rs:9", "/work/proj/src/b.rs", 9],
    ]);
  });
});

describe("LinkDetector", () => {
  it("finds a link split across chunks, even inside an escape sequence, exactly once", () => {
    const raw = "ok \x1b[36mhttp://local" + "host:51\x1b" + "[1m73/\x1b[0m done src/a" + ".ts:1";
    const chunks = ["ok \x1b[36mhttp://local", "host:51\x1b", "[1m73/\x1b[0m done src/a", ".ts:1"];
    const d = new LinkDetector(posix);
    const spans = [...chunks.flatMap((c) => d.push(c)), ...d.flush()];
    expect(spans.map((s) => s.text)).toEqual(["http://localhost:5173/", "src/a.ts:1"]);
    expect(slices(raw, spans)).toEqual(["http://localhost:51\x1b[1m73/", "src/a.ts:1"]);
    // Same answer as scanning the whole stream at once.
    expect(spans).toEqual(detectLinks(raw, posix));
  });

  it("splitting at every position gives the same links", () => {
    const raw = "a \x1b[4mC:\\x\\y.ts:2:3\x1b[24m b https://e.com/p c\n";
    const whole = detectLinks(raw, win);
    for (let i = 1; i < raw.length; i++) {
      const d = new LinkDetector(win);
      expect([...d.push(raw.slice(0, i)), ...d.push(raw.slice(i)), ...d.flush()]).toEqual(whole);
    }
  });

  it("doesn't hold back an endless token", () => {
    const d = new LinkDetector(posix, { maxCarry: 64 });
    d.push("x".repeat(100));
    expect(d.push(" http://localhost:1234 ").map((s) => s.offset)).toEqual([101]);
  });
});
