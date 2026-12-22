// Visuals and images end to end (decisions/0007, PLAN M3.21): the real engine and store, the fake
// provider child process. Guards: a visual and its blob survive a restart, size limits hold, an
// image path outside the checkout is refused (through a junction too), and provider image events
// become image items.
import { randomUUID } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Item, type ItemId, type ThreadSnapshot, VISUAL_LIMITS } from "@mythra/protocol";
import type { ShowArgs } from "@mythra/protocol/mcp";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentCaller } from "../delegation/context.ts";
import { Harness, principal, until } from "../engine/testing/harness.ts";

/** A 1×1 PNG. */
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

/** A thread whose first turn is running (blocked until a steer or Stop) and the agent caller. */
async function runningThread(harness: Harness) {
  const { threadId, turnId } = await harness.newThread(await harness.project(), "show me");
  const t = await until(async () => {
    const x = await harness.turn(threadId, turnId as string);
    return x.status === "running" ? x : null;
  });
  const caller: AgentCaller = {
    threadId: threadId as AgentCaller["threadId"],
    generation: t.runtime.generation,
    depth: 0,
    maxDepth: 2,
    ceiling: "full",
  };
  return { threadId, turnId: turnId as string, caller };
}

const show = (c: AgentCaller, a: Partial<ShowArgs> & { title: string }) =>
  (h as Harness).engine.agent.show(c, a as ShowArgs).then((r) => r.result);

const items = async (threadId: string) =>
  ((await h?.snapshot<ThreadSnapshot>("thread", { threadId }))?.items ?? []) as Item[];

const readBlob = async (digest: string) => {
  const r = await (h as Harness).engine.dispatch(principal(), {
    method: "blob.read",
    params: { digest },
  });
  if (!r.ok) throw new Error(r.error.message);
  return r.result as { dataBase64: string; size: number; mime: string };
};

const blocked = () => turn().text("working").step({ op: "waitSteer" }).end();

describe("mythra_show", () => {
  it("keeps a visual and its blob across an engine restart", async () => {
    h = await Harness.start({ turns: [blocked()] });
    const { threadId, caller } = await runningThread(h);
    const big = `<p>${"x".repeat(VISUAL_LIMITS.inlineBytes + 10)}</p>`;
    const small = await show(caller, { title: "Flow", mermaid: "flowchart LR\n A --> B" });
    const large = await show(caller, { title: "Report", html: big, height: 300 });
    expect(small).toMatchObject({ shown: true, kind: "mermaid" });
    expect(large).toMatchObject({ shown: true, kind: "html", bytes: big.length });

    await h.crashAndRestart();

    const visuals = (await items(threadId)).filter((i) => i.type === "visual");
    expect(visuals).toHaveLength(2);
    expect(visuals[0]).toMatchObject({ kind: "mermaid", content: "flowchart LR\n A --> B" });
    const blobItem = visuals[1];
    if (blobItem?.type !== "visual" || !blobItem.blob) throw new Error("expected a blob visual");
    expect(blobItem).toMatchObject({ title: "Report", height: 300, size: big.length });
    expect(blobItem.content).toBeUndefined();
    const read = await readBlob(blobItem.blob.digest);
    expect(Buffer.from(read.dataBase64, "base64").toString("utf8")).toBe(big);
    expect(read.mime).toBe("text/html");
  });

  it("refuses an item over its byte limit and a turn over its item limit", async () => {
    h = await Harness.start({ turns: [blocked()] });
    const { caller } = await runningThread(h);
    // Under the character limit, over the byte limit: 3 bytes per character.
    const wide = `<svg>${"€".repeat(VISUAL_LIMITS.svgBytes / 2)}</svg>`;
    await expect(show(caller, { title: "Wide", svg: wide })).rejects.toMatchObject({
      code: "visual_limit",
    });
    for (let i = 0; i < VISUAL_LIMITS.perTurnItems; i++) {
      await show(caller, { title: `v${i}`, svg: "<svg/>" });
    }
    await expect(show(caller, { title: "one more", svg: "<svg/>" })).rejects.toMatchObject({
      code: "visual_limit",
    });
  });

  // A page built on a CDN reached the user as a "Blocked" panel before the agent knew.
  it("refuses a page that needs the web and says what a page will miss", async () => {
    h = await Harness.start({ turns: [blocked()] });
    const { threadId, caller } = await runningThread(h);
    const cdn = "https://cdn.example.com/chart.js";
    for (const html of [
      `<script src="${cdn}"></script><p>x</p>`,
      '<link rel="stylesheet" href=//cdn.example.com/a.css>',
      '<style>@import url("https://cdn.example.com/a.css");</style>',
    ]) {
      await expect(show(caller, { title: "CDN", html })).rejects.toMatchObject({ code: "refused" });
    }
    const gap = await show(caller, { title: "Gap", html: '<img src="https://example.com/a.png">' });
    expect(gap.notes?.[0]).toContain("https://example.com/a.png");
    const fine =
      `<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet"><!-- <script src="${cdn}"></script> -->` +
      '<a href="https://example.com">docs</a><svg xmlns="http://www.w3.org/2000/svg"></svg>';
    expect(await show(caller, { title: "Fine", html: fine })).not.toHaveProperty("notes");
    expect((await items(threadId)).filter((i) => i.type === "visual")).toHaveLength(2);
  });

  it("keeps every version of a page it updates, and refuses to replace what isn't one", async () => {
    h = await Harness.start({ turns: [blocked()] });
    const { threadId, caller } = await runningThread(h);
    const first = await show(caller, { title: "Plan", html: "<p>1</p>" });
    const second = await show(caller, { title: "Plan", html: "<p>2</p>", replaces: first.itemId });
    // An older id still leads to the page: the new version follows the newest.
    const third = await show(caller, { title: "Plan", html: "<p>3</p>", replaces: first.itemId });
    expect([second.version, third.version]).toEqual([2, 3]);
    const visuals = (await items(threadId)).filter((i) => i.type === "visual");
    expect(visuals.map((v) => v.type === "visual" && [v.content, v.update])).toEqual([
      ["<p>1</p>", undefined],
      ["<p>2</p>", { of: first.itemId, version: 2, replaces: first.itemId }],
      ["<p>3</p>", { of: first.itemId, version: 3, replaces: second.itemId }],
    ]);
    const other = await h.newThread(await h.project(), "elsewhere");
    const theirs = (await items(other.threadId)).find((i) => i.type === "user");
    await expect(
      show(caller, { title: "No", html: "<p/>", replaces: theirs?.id as ItemId }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("hands the agent a window's picture of its page, and says so when no window is open", async () => {
    h = await Harness.start({ turns: [blocked()] });
    const { caller } = await runningThread(h);
    const { engine } = h;
    const args = { title: "Plan", html: "<p>x</p>", check: "dark" } as ShowArgs;
    const alone = await engine.agent.show(caller, args);
    expect(alone.pngBase64).toBeUndefined();
    expect(alone.result.check).toMatchObject({ failed: expect.stringContaining("window") });

    const facts = {
      mode: "dark",
      width: 720,
      height: 90,
      cut: false,
      blank: false,
      errors: ["boom"],
      blocked: [],
    };
    engine.onVisualCheck((ask) => {
      expect(ask).toMatchObject({ kind: "html", content: "<p>x</p>", mode: "dark" });
      const answer = (pngBase64: string) => ({
        method: "visual.checked",
        params: {
          cmd: { id: randomUUID() },
          args: { checkId: ask.checkId, outcome: { pngBase64, facts } },
        },
      });
      void engine
        .dispatch(principal(), answer(PNG_B64))
        .then(() => engine.dispatch(principal("late"), answer("AAAA")));
      return 2;
    });
    const seen = await engine.agent.show(caller, args);
    expect(seen).toMatchObject({ pngBase64: PNG_B64, result: { shown: true, check: facts } });
  });

  it("puts the project's pictures in a page, and never one from outside the checkout", async () => {
    h = await Harness.start({ turns: [blocked()] });
    const { threadId, caller } = await runningThread(h);
    const png = Buffer.from(PNG_B64, "base64");
    mkdirSync(join(h.projectDir, "img"), { recursive: true });
    writeFileSync(join(h.projectDir, "img", "a b.png"), png);
    writeFileSync(join(h.projectDir, "logo.svg"), "<svg onload='alert(1)'></svg>");
    writeFileSync(join(h.projectDir, "keys.png"), "TOKEN=abc");
    const outside = join(h.dataDir, "..", "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.png"), png);
    symlinkSync(outside, join(h.projectDir, "linked"), "junction");
    const data = `data:image/png;base64,${PNG_B64}`;
    const page = async (html: string) => {
      const { notes } = await show(caller, { title: "Page", html });
      const item = (await items(threadId)).findLast((i) => i.type === "visual");
      return { html: item?.type === "visual" ? item.content : undefined, notes: notes ?? [] };
    };

    const good = await page(
      `<img src="img/a%20b.png" srcset="img/a%20b.png 2x" alt="A"><div style="background:url('./img/a b.png')"></div>` +
        `<svg><image href="/logo.svg"/></svg><!-- <img src="old.png"> --><script>x='<img src="img/a b.png">';y='<img src="\${z}.png">'</script>`,
    );
    const svg = `data:image/svg+xml;base64,${Buffer.from("<svg onload='alert(1)'></svg>").toString("base64")}`;
    expect(good).toEqual({
      html:
        `<img src="${data}" alt="A"><div style="background:url(${data})"></div>` +
        `<svg><image href="${svg}"/></svg><!-- <img src="old.png"> --><script>x='<img src="${data}">';y='<img src="\${z}.png">'</script>`,
      notes: [],
    });

    const refused = [
      join(outside, "secret.png"),
      "../outside/secret.png",
      "linked/secret.png",
      `file:///${join(outside, "secret.png").replaceAll("\\", "/")}`,
      "keys.png",
      "nothing.png",
      "\\\\share.example\\x\\a.png",
      "%5C%5Cshare.example%5Cx%5Ca.png",
      "file:////share.example/x/a.png",
    ];
    for (const src of refused) {
      const bad = await page(`<p>x</p><img src="${src}"><i style="background:url(${src})"></i>`);
      expect(bad.html, src).not.toContain("data:");
      expect(bad.html, src).toContain("mythra-missing");
      expect(bad.notes.join(), src).toContain(src);
    }
  });

  it("shows an image inside the checkout and refuses one outside it, also through a junction", async () => {
    h = await Harness.start({ turns: [blocked()] });
    const { threadId, caller } = await runningThread(h);
    writeFileSync(join(h.projectDir, "shot.png"), Buffer.from(PNG_B64, "base64"));
    const outside = join(h.dataDir, "..", "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.png"), Buffer.from(PNG_B64, "base64"));
    // A junction needs no privileges on Windows; elsewhere it's a directory symlink.
    symlinkSync(outside, join(h.projectDir, "linked"), "junction");

    const ok = await show(caller, {
      title: "After",
      imagePath: "shot.png",
      imageSource: "screenshot",
    });
    expect(ok).toMatchObject({ kind: "image" });
    for (const imagePath of [
      join(outside, "secret.png"),
      "../outside/secret.png",
      "linked/secret.png",
    ]) {
      await expect(show(caller, { title: "No", imagePath })).rejects.toMatchObject({
        code: "path_outside",
      });
    }
    const images = (await items(threadId)).filter((i) => i.type === "image");
    expect(images).toEqual([
      expect.objectContaining({ source: "screenshot", mime: "image/png", width: 1, height: 1 }),
    ]);
  });
});

describe("provider images", () => {
  it("become image items; a path outside the checkout becomes one notice", async () => {
    h = await Harness.start({
      turns: [
        turn()
          .tool("t1", "read", "Read shot.png")
          .step({
            op: "image",
            id: "t1:image:0",
            source: "toolResult",
            base64: PNG_B64,
            alt: "Read shot.png",
          })
          .toolEnd("t1")
          .step({ op: "image", id: "v1", source: "file", path: "../../etc/passwd.png" })
          .step({ op: "image", id: "v2", source: "file", path: "C:/elsewhere/x.png" })
          .end(),
      ],
    });
    const { threadId, turnId } = await h.newThread(await h.project(), "look");
    const all = await until(async () => {
      const t = await h?.turn(threadId, turnId as string);
      return t?.status === "completed" ? await items(threadId) : null;
    });
    const image = all.find((i) => i.type === "image");
    if (image?.type !== "image") throw new Error("expected an image item");
    expect(image).toMatchObject({
      source: "toolResult",
      mime: "image/png",
      width: 1,
      alt: "Read shot.png",
    });
    expect((await readBlob(image.blob.digest)).dataBase64).toBe(PNG_B64);
    const notices = all.filter(
      (i) => i.type === "notice" && i.text.includes("didn't show an image"),
    );
    expect(notices).toHaveLength(1);
  });
});
