// The drawer's two pure parts that can lose or invent things: the Run log (output must never be
// shown twice or go missing across a reconnect's resnapshot, whatever the characters) and the link
// detector (a wrong target opens the wrong file or a bogus URL).
import { utf8Length } from "@mythra/client";
import { describe, expect, it } from "vitest";
import { findLinks } from "./links.ts";
import { OutputLog } from "./log.ts";

/** A stream as the engine sends it: one string, read as buffers of byte offsets. */
function stream(all: string) {
  const at = (chars: number) => utf8Length(all.slice(0, chars));
  return {
    /** The buffer holding chars [from, to). */
    buf: (from: number, to: number) => ({
      tail: all.slice(from, to),
      tailOffset: at(from),
      endOffset: at(to),
    }),
  };
}
const texts = (log: OutputLog) => log.lines.map((l) => l.text);

describe("the Run log", () => {
  it("shows every line once across appends, a resnapshot and a trimmed tail", () => {
    const all = "▶ vite ✓ ready\nLocal: http://localhost:5173/\n🎉 built\nwatching…\n";
    const s = stream(all);
    const log = new OutputLog();
    log.sync(s.buf(0, 10)); // first snapshot, cut mid-line
    log.sync(s.buf(0, 30)); // appended
    // Reconnect: a fresh snapshot whose tail starts later but overlaps what was read.
    log.sync(s.buf(20, 50));
    log.sync(s.buf(20, 50)); // the same again: nothing new
    log.sync(s.buf(45, all.length));
    expect(texts(log)).toEqual([
      "▶ vite ✓ ready",
      "Local: http://localhost:5173/",
      "🎉 built",
      "watching…",
    ]);
    expect(log.cut).toBe(false);
  });

  it("starts over, marked cut, when the buffer begins after what was read", () => {
    const s = stream("one\ntwo\nthree\n");
    const log = new OutputLog();
    log.sync(s.buf(0, 4));
    log.sync(s.buf(8, 14));
    expect(texts(log)).toEqual(["three"]);
    expect(log.cut).toBe(true);
  });

  it("keeps colours, rewrites a line on a lone \\r, and joins \\r\\n split across batches", () => {
    const log = new OutputLog();
    const raw = "\x1b[32mok\x1b[0m done\r\nprogress 10%\rprogress 100%\r";
    const s = stream(`${raw}\nnext\x1b[1`);
    log.sync(s.buf(0, raw.length));
    log.sync(s.buf(0, raw.length + 8)); // "\nnext" plus an escape cut in half
    expect(texts(log)).toEqual(["ok done", "progress 100%", "next"]);
    expect(log.lines[0]?.runs).toEqual([
      { text: "ok", style: "green" },
      { text: " done", style: "" },
    ]);
  });
});

describe("links", () => {
  const win = { cwd: "C:\\dev\\app" };

  it("finds dev-server URLs and drops sentence punctuation", () => {
    const found = findLinks("Local: http://localhost:5173/, or 0.0.0.0:8080.", win);
    expect(found.map((l) => [l.text, l.target])).toEqual([
      ["http://localhost:5173/", "http://localhost:5173/"],
      ["0.0.0.0:8080", "http://localhost:8080"],
    ]);
  });

  it("resolves relative and absolute Windows paths with a position", () => {
    const found = findLinks("src/app.ts:12:5 - error; see C:\\dev\\app\\README.md(3,1)", win);
    expect(found.map(({ target, line, column }) => ({ target, line, column }))).toEqual([
      { target: "C:\\dev\\app\\src\\app.ts", line: 12, column: 5 },
      { target: "C:\\dev\\app\\README.md", line: 3, column: 1 },
    ]);
  });

  it("never links UNC paths or bare words", () => {
    expect(findLinks("\\\\server\\share\\x.ts:1 and version 1.2.3", win)).toEqual([]);
  });

  it("resolves POSIX paths against a POSIX checkout", () => {
    const [link] = findLinks("at ../lib/x.js:4", { cwd: "/home/me/app" });
    expect(link?.target).toBe("/home/me/lib/x.js");
  });
});
