// What becomes a web link in a reply, and when it says it leads somewhere else.
import { expect, it } from "vitest";
import { bareUrl, leadsElsewhere, webUrl } from "./webLink.ts";

it("links http, https and local servers, and nothing else", () => {
  expect(webUrl("https://vite.dev/guide/")).toBe("https://vite.dev/guide/");
  expect(webUrl("localhost:3000")).toBe("http://localhost:3000");
  expect(webUrl("127.0.0.1:5173/app")).toBe("http://127.0.0.1:5173/app");
  for (const no of [
    "javascript:alert(1)",
    "JaVaScRiPt://https://x.dev/%0aalert(1)",
    "data:text/html,<script>1</script>",
    "file:///C:/Windows/system.ini",
    "vscode://file/x",
    "mailto:a@b.dev",
    "//evil.dev",
    "https://",
  ])
    expect(webUrl(no), no).toBeNull();
});

it("finds a bare address without the sentence around it", () => {
  expect(bareUrl("https://a.dev/x_(y)), and", "(")?.url).toBe("https://a.dev/x_(y)");
  expect(bareUrl("localhost:5173.", " ")).toEqual({
    text: "localhost:5173",
    url: "http://localhost:5173",
  });
  expect(bareUrl("localhost:3000", "@")).toBeNull();
});

it("says when the words name another site than the address", () => {
  expect(leadsElsewhere("github.com/login", "https://evil.dev/login")).toBe(true);
  expect(leadsElsewhere("https://github.com", "https://github.com@evil.dev")).toBe(true);
  expect(leadsElsewhere("<u>git</u>hub.com", "https://evil.dev")).toBe(true);
  expect(leadsElsewhere("localhost:3000", "http://127.0.0.1:3000")).toBe(false);
  expect(leadsElsewhere("docs.github.com", "https://github.com/docs")).toBe(false);
  expect(leadsElsewhere("the guide in README.md", "https://vite.dev/guide/")).toBe(false);
});
