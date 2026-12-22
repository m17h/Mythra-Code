// Which words of a reply are asked about as files: a wrong yes is a query for nothing, a wrong no is
// a file the user can't click. The engine has the last word on what exists.
import type { LocatedFile } from "@mythra/protocol";
import { expect, it } from "vitest";
import { barePath, codePath, linkPath } from "./fileRef.ts";
import { ThreadFiles } from "./files.ts";

it("reads a path off code, links and text, without its position", () => {
  const code = {
    "src/app.ts": "src/app.ts",
    "src/app.ts:42:5": "src/app.ts",
    "src/app.ts:42-50": "src/app.ts",
    "src/app.ts#L42-L50": "src/app.ts",
    "src/app.ts(14,7)": "src/app.ts",
    "app/(shop)/[id]/page.tsx": "app/(shop)/[id]/page.tsx",
    "C:\\dev\\a, b\\app.ts:42": "C:\\dev\\a, b\\app.ts",
    "package.json": "package.json",
    Dockerfile: "Dockerfile",
  };
  for (const [text, path] of Object.entries(code)) expect(codePath(text), text).toBe(path);
  const names = ["@types/node", "https://a.dev/x.ts", "http://localhost:5173/", "1.2.3", "v2.0"];
  for (const text of [...names, "useState", "src/**/*.ts", "\\\\host\\share\\a.ts", "~/.ssh", ".."])
    expect(codePath(text), text).toBeNull();

  expect(linkPath("file:///C:/my%20app/a.ts#L3")).toBe("C:/my app/a.ts");
  expect(linkPath("/C:/dev/a.ts:3")).toBe("C:/dev/a.ts");
  expect(linkPath("/home/me/a.ts")).toBe("/home/me/a.ts");
  expect(linkPath("#setup")).toBeNull();
  expect(linkPath("mailto:a@b.dev")).toBeNull();
  expect(barePath("C:\\dev\\app.ts:4 is new")).toBe("C:\\dev\\app.ts:4");
  expect(barePath("/ or not")).toBeNull();
});

it("asks once for everything the replies on screen want, and keeps each message's answer", async () => {
  const asked: string[][] = [];
  let there: string[] = ["a.ts"];
  const files = new ThreadFiles(async (paths) => {
    asked.push(paths);
    const found = paths.filter((p) => there.includes(p));
    return found.map((path): LocatedFile => ({ path, fullPath: `/p/${path}`, dir: false }));
  });
  const answered = () => new Promise<void>((done) => files.subscribe(done));
  let next = answered();
  files.want("m1", "a.ts");
  files.want("m1", "later.ts");
  files.want("m2", "a.ts");
  await next;
  files.want("m1", "later.ts");
  expect(asked).toEqual([["a.ts", "later.ts"]]);
  expect(files.get("m2", "a.ts")?.fullPath).toBe("/p/a.ts");

  there = ["a.ts", "later.ts"];
  next = answered();
  files.want("m3", "later.ts");
  await next;
  expect(files.get("m3", "later.ts")).not.toBeNull();
  expect(files.get("m1", "later.ts")).toBeNull();
});
