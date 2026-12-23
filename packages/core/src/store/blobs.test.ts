import { stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BlobStore, blobRef, blobRefCount, blobUnref, gcBlobs } from "./blobs.ts";
import { sha256Hex } from "./hash.ts";
import { openStore } from "./store.ts";
import { tempDir } from "./testing/seed.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const AT = "2026-12-19T10:00:00.000Z";
const HOUR = 60 * 60 * 1000;
/** Text per frame of a packed file (packed-file.ts). */
const FRAME = 256 * 1024;

async function age(path: string, ms: number) {
  const t = new Date(Date.now() - ms);
  await utimes(path, t, t);
}

describe("digest blobs", () => {
  it("dedupes by digest and GC deletes only old, unreferenced files", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const store = await openStore({ dataDir: t.dir });
    cleanups.push(() => store.close());
    const blobs = new BlobStore(join(t.dir, "blobs"));

    const kept = await blobs.put("referenced output");
    const shared = await blobs.put("held by two owners");
    const orphan = await blobs.put("nobody wants me");
    const fresh = await blobs.put("written just now, ref not committed yet");
    expect(await blobs.put("referenced output")).toEqual(kept);
    expect(kept.digest).toBe(sha256Hex("referenced output"));
    expect((await blobs.read(kept.digest)).toString()).toBe("referenced output");

    await store.transact({
      writes: [
        blobRef(kept.digest, "item", "itm_1", AT),
        blobRef(kept.digest, "item", "itm_1", AT), // idempotent
        blobRef(shared.digest, "item", "itm_2", AT),
        blobRef(shared.digest, "checkRun", "ckr_1", AT),
      ],
    });
    expect(await blobRefCount(store, kept.digest)).toBe(1);
    expect(await blobRefCount(store, shared.digest)).toBe(2);
    await store.transact({ writes: [blobUnref("item", "itm_2")] });
    expect(await blobRefCount(store, shared.digest)).toBe(1);

    for (const b of [kept, shared, orphan]) await age(blobs.path(b.digest), 2 * HOUR);
    const strayTmp = join(t.dir, "blobs", "tmp", "abandoned.part");
    await writeFile(strayTmp, "half");
    await age(strayTmp, 2 * HOUR);

    const result = await gcBlobs(blobs, store, { graceMs: HOUR });
    expect(result.deleted).toEqual([orphan.digest]);
    expect(await blobs.has(orphan.digest)).toBe(false);
    for (const b of [kept, shared, fresh]) expect(await blobs.has(b.digest)).toBe(true);
    expect(result.kept).toBe(3);

    // Dropping the last reference makes it collectable; re-putting refreshes its age instead.
    await store.transact({ writes: [blobUnref("checkRun", "ckr_1", shared.digest)] });
    await blobs.put("held by two owners");
    expect((await gcBlobs(blobs, store, { graceMs: HOUR })).deleted).toEqual([]);
    const later = Date.now() + 2 * HOUR;
    expect(
      (await gcBlobs(blobs, store, { graceMs: HOUR, now: () => later })).deleted.sort(),
    ).toEqual([shared.digest, fresh.digest].sort());
  });

  it("keeps text compressed, and reads any part of it as it was", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const store = await openStore({ dataDir: t.dir });
    cleanups.push(() => store.close());
    const blobs = new BlobStore(join(t.dir, "blobs"));

    // Three frames and a bit, with characters of several bytes across their edges.
    const text = Buffer.from(
      Array.from({ length: 20_000 }, (_, i) => `${i} ✓ ein Prüfschritt läuft → 例\n`).join(""),
    );
    expect(text.length).toBeGreaterThan(3 * FRAME);
    const file = join(t.dir, "tool.log");
    await writeFile(file, text);
    const stored = await blobs.putFile(file);
    expect(stored).toEqual({ digest: sha256Hex(text), size: text.length });
    expect(await blobs.put(text)).toEqual(stored);
    const packed = `${blobs.path(stored.digest)}.z`;
    expect((await stat(packed)).size).toBeLessThan(text.length / 4);

    expect((await blobs.read(stored.digest)).equals(text)).toBe(true);
    for (const [from, length] of [
      [0, 10],
      [FRAME - 5, 10],
      [FRAME, FRAME],
      [FRAME + 7, 2 * FRAME],
      [text.length - 3, 100],
      [text.length, 10],
    ] as const) {
      const part = await blobs.readRange(stored.digest, from, length);
      expect(part.size).toBe(text.length);
      expect(part.data.equals(text.subarray(from, from + length))).toBe(true);
    }

    // Exactly one frame, and bytes that aren't text, which stay as they are.
    const whole = await blobs.put("x".repeat(FRAME));
    expect((await blobs.read(whole.digest)).toString()).toBe("x".repeat(FRAME));
    const image = await blobs.put(Buffer.alloc(10_000, 0));
    expect((await stat(blobs.path(image.digest))).size).toBe(10_000);

    await age(packed, 2 * HOUR);
    expect((await gcBlobs(blobs, store, { graceMs: HOUR })).deleted).toEqual([stored.digest]);
  });
});
