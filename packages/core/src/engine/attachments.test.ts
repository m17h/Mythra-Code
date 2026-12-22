// Image attachments end to end (protocol.md §4.3 `blob.put`, §5.5a): uploads are checked by their
// bytes and stored once; drafts, queue entries and turns hold their images against blob GC; the
// provider gets the bytes with the message, and the timeline shows them as image items.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { BlobRef, Item } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { BlobStore, gcBlobs } from "../store/blobs.ts";
import { Harness, principal, until } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

// A 1×1 PNG and a 1×1 GIF.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const GIF = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
).toString("base64");

const put = async (name: string, mime: string, dataBase64: string) =>
  (await (h as Harness).ok<{ blob: BlobRef }>("blob.put", { name, mime, dataBase64 })).blob;
const blobFiles = () =>
  readdirSync(join((h as Harness).dataDir, "blobs"), { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== "tmp")
    .flatMap((d) => readdirSync(join((h as Harness).dataDir, "blobs", d.name)));

describe("attachments", () => {
  it("stores the same image once however often it's uploaded, typed by its bytes", async () => {
    h = await Harness.start({ turns: [] });
    const a = await put("shot.png", "image/png", PNG);
    // A retry under a new command id, another name, a wrong MIME hint: still the same blob.
    const b = await put("copy.jpg", "image/jpeg", PNG);
    expect(b.digest).toBe(a.digest);
    expect(a).toMatchObject({ mime: "image/png", size: 70, name: "shot.png" });
    expect(b.mime).toBe("image/png");
    expect(blobFiles()).toEqual([a.digest]);
  });

  it("refuses SVG and anything else that isn't a raster image, storing nothing", async () => {
    h = await Harness.start({ turns: [] });
    for (const [name, mime, data] of [
      ["logo.svg", "image/svg+xml", SVG],
      ["notes.png", "image/png", Buffer.from("just text").toString("base64")],
    ]) {
      const r = await h.dispatch("blob.put", { name, mime, dataBase64: data });
      expect(!r.ok && r.error.data.code).toBe("INVALID_PARAMS");
    }
    expect(() => blobFiles()).toThrow(); // the blob folder was never even made
  });

  it("keeps an image a draft holds through blob GC, and reads it back after a reload", async () => {
    h = await Harness.start({ turns: [] });
    const { threadId } = await h.newThread(await h.project());
    const kept = await put("kept.png", "image/png", PNG);
    const loose = await put("loose.gif", "image/gif", GIF);
    // The client's MIME and size are replaced by what the engine reads from the file.
    await h.ok("draft.set", {
      threadId,
      text: "look",
      attachments: [{ ...kept, mime: "text/html", size: 1 }],
    });
    const blobs = new BlobStore(join(h.dataDir, "blobs"));
    const later = () => Date.now() + 2 * 60 * 60 * 1000;
    expect((await gcBlobs(blobs, h.engine.store, { now: later })).deleted).toEqual([loose.digest]);
    const draft = (await h.thread(threadId)).draft;
    expect(draft?.attachments).toEqual([kept]);
    const read = await h.engine.dispatch(principal(), {
      method: "blob.read",
      params: { digest: kept.digest },
    });
    expect(read.ok && read.result).toMatchObject({ mime: "image/png", size: 70 });

    // Taken out of the draft, it's free to go.
    await h.ok("draft.set", { threadId, text: "look", attachments: [] });
    expect((await gcBlobs(blobs, h.engine.store, { now: later })).deleted).toEqual([kept.digest]);
    const gone = await h.dispatch("draft.set", { threadId, text: "x", attachments: [kept] });
    expect(!gone.ok && gone.error.message).toMatch(/isn't on this host any more/);
  });

  it("keeps feedback in the draft, sends it with the message and shows it on the user's item", async () => {
    h = await Harness.start({ turns: [turn().text("Fixed.").end()] });
    const { threadId } = await h.newThread(await h.project());
    const feedback = [{ itemId: "itm_1", text: "All tests pass." }];
    await h.ok("draft.set", { threadId, text: "no", attachments: [], feedback });
    expect((await h.thread(threadId)).draft?.feedback).toEqual(feedback);
    await h.ok("draft.set", { threadId, text: "no", attachments: [] });
    expect((await h.thread(threadId)).draft).not.toHaveProperty("feedback");

    const rev = (await h.thread(threadId)).thread.rev;
    const { turnId } = await h.ok(
      "turn.send",
      { threadId, input: { text: "One fails.", feedback } },
      { expectRev: rev },
    );
    await until(async () => (await h?.turn(threadId, turnId as string))?.status === "completed");
    expect(h.counts.sent[0]).toMatchObject({ text: "One fails.", feedback });
    const items = (await h.thread(threadId)).items;
    expect(items.find((i) => i.type === "user")).toMatchObject({ text: "One fails.", feedback });
  });

  it("sends attached images with the message and shows them as image items", async () => {
    h = await Harness.start({ turns: [turn().text("a dot").end()], caps: { images: true } });
    const image = await put("dot.png", "image/png", PNG);
    const { threadId } = await h.newThread(await h.project());
    const rev = (await h.thread(threadId)).thread.rev;
    const { turnId } = await h.ok(
      "turn.send",
      { threadId, input: { text: "what is it?", attachments: [image] } },
      { expectRev: rev },
    );
    await until(async () => (await h?.turn(threadId, turnId as string))?.status === "completed");
    expect(h.counts.sent[0]?.images).toEqual([
      { mime: "image/png", dataBase64: PNG, name: "dot.png" },
    ]);
    const items = (await h.thread(threadId)).items;
    expect(items.find((i) => i.type === "user")).toMatchObject({ attachments: [image] });
    expect(
      items.find((i): i is Extract<Item, { type: "image" }> => i.type === "image"),
    ).toMatchObject({ source: "attachment", mime: "image/png", blob: image });
    const owners = await h.engine.store.all<{ owner_type: string }>(
      "SELECT DISTINCT owner_type FROM blob_refs WHERE digest = ? ORDER BY owner_type",
      [image.digest],
    );
    expect(owners.map((o) => o.owner_type)).toEqual(["item", "turn"]);
  });
});
