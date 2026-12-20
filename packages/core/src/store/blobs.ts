// Large outputs and attachments as files addressed by their sha256 (PLAN.md section 2), under
// `<dataDir>/blobs/<first two hex>/<digest>`. A blob is live while any `blob_refs` row names it;
// `blobRef`/`blobUnref` are transaction writes, so a reference commits with the row that holds it.
// `gcBlobs` deletes unreferenced files once they're older than a grace period, which covers a blob
// written just before the transaction that references it commits.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { classifyFsError } from "./errors.ts";
import type { Write } from "./messages.ts";
import type { Store } from "./store.ts";

const DIGEST = /^[0-9a-f]{64}$/;
const TMP_DIR = "tmp";

export interface StoredBlob {
  digest: string;
  size: number;
}

export class BlobStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  path(digest: string): string {
    if (!DIGEST.test(digest)) throw new Error(`not a sha256 digest: ${digest}`);
    return join(this.root, digest.slice(0, 2), digest);
  }

  async put(data: Uint8Array | string): Promise<StoredBlob> {
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const digest = createHash("sha256").update(bytes).digest("hex");
    await this.store(digest, (tmp) => writeFile(tmp, bytes, { flag: "wx" }));
    return { digest, size: bytes.byteLength };
  }

  /** Copies a file in by streaming it, for outputs too big to hold in memory. */
  async putFile(source: string): Promise<StoredBlob> {
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of createReadStream(source)) {
      hash.update(chunk as Buffer);
      size += (chunk as Buffer).byteLength;
    }
    const digest = hash.digest("hex");
    await this.store(digest, (tmp) => copyFile(source, tmp));
    return { digest, size };
  }

  read(digest: string): Promise<Buffer> {
    return readFile(this.path(digest));
  }

  /** Up to `length` bytes from `offset`, and the blob's total size. */
  async readRange(
    digest: string,
    offset: number,
    length: number,
  ): Promise<{ data: Buffer; size: number }> {
    const fh = await open(this.path(digest), "r");
    try {
      const size = (await fh.stat()).size;
      const n = Math.max(0, Math.min(length, size - offset));
      const data = Buffer.alloc(n);
      if (n > 0) await fh.read(data, 0, n, offset);
      return { data, size };
    } finally {
      await fh.close();
    }
  }

  async has(digest: string): Promise<boolean> {
    try {
      await stat(this.path(digest));
      return true;
    } catch {
      return false;
    }
  }

  /** Writes through a temp file and renames, so a digest path only ever holds complete content. */
  private async store(digest: string, write: (tmp: string) => Promise<void>): Promise<void> {
    const target = this.path(digest);
    try {
      if (await this.has(digest)) {
        // Already here: refresh its age so a GC pass that started earlier won't take it.
        const now = new Date();
        await utimes(target, now, now);
        return;
      }
      const tmpDir = join(this.root, TMP_DIR);
      await mkdir(tmpDir, { recursive: true });
      await mkdir(join(this.root, digest.slice(0, 2)), { recursive: true });
      const tmp = join(tmpDir, `${digest}.${randomUUID()}`);
      try {
        await write(tmp);
        await rename(tmp, target);
      } finally {
        await rm(tmp, { force: true });
      }
    } catch (err) {
      throw classifyFsError(err);
    }
  }
}

/** A transaction write that makes `owner` hold `digest` (stored as `mime`). Idempotent. */
export function blobRef(
  digest: string,
  ownerType: string,
  ownerId: string,
  at: string,
  mime?: string,
): Write {
  return {
    sql: `INSERT INTO blob_refs (digest, owner_type, owner_id, created_at, mime)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    params: [digest, ownerType, ownerId, at, mime ?? null],
  };
}

/** A transaction write that drops `owner`'s hold on `digest` (or on every blob, without one). */
export function blobUnref(ownerType: string, ownerId: string, digest?: string): Write {
  return digest === undefined
    ? {
        sql: "DELETE FROM blob_refs WHERE owner_type = ? AND owner_id = ?",
        params: [ownerType, ownerId],
      }
    : {
        sql: "DELETE FROM blob_refs WHERE digest = ? AND owner_type = ? AND owner_id = ?",
        params: [digest, ownerType, ownerId],
      };
}

export async function blobRefCount(store: Store, digest: string): Promise<number> {
  const row = await store.get<{ n: number }>(
    "SELECT count(*) AS n FROM blob_refs WHERE digest = ?",
    [digest],
  );
  return row?.n ?? 0;
}

export interface GcResult {
  deleted: string[];
  kept: number;
}

/**
 * Deletes blob files that no row references and that are older than `graceMs`, plus abandoned
 * temp files. Order matters: files are listed first and references read after, so a reference
 * committed during the pass is seen; each candidate is re-checked for age right before deletion.
 */
export async function gcBlobs(
  blobs: BlobStore,
  store: Store,
  opts: { graceMs?: number; now?: () => number } = {},
): Promise<GcResult> {
  const graceMs = opts.graceMs ?? 60 * 60 * 1000;
  const now = opts.now ?? Date.now;
  const old = async (path: string) => {
    try {
      return now() - (await stat(path)).mtimeMs > graceMs;
    } catch {
      return false;
    }
  };

  const candidates: { digest: string; path: string }[] = [];
  let kept = 0;
  for (const shard of await readdirOrEmpty(blobs.root)) {
    if (shard === TMP_DIR) continue;
    for (const name of await readdirOrEmpty(join(blobs.root, shard))) {
      if (!DIGEST.test(name)) continue;
      const path = join(blobs.root, shard, name);
      if (await old(path)) candidates.push({ digest: name, path });
      else kept++;
    }
  }

  const referenced = new Set<string>();
  const cursor = await store.cursor<{ digest: string }>("SELECT DISTINCT digest FROM blob_refs");
  for await (const page of cursor) for (const r of page) referenced.add(r.digest);

  const deleted: string[] = [];
  for (const c of candidates) {
    if (referenced.has(c.digest) || !(await old(c.path))) {
      kept++;
      continue;
    }
    await rm(c.path, { force: true });
    deleted.push(c.digest);
  }
  const tmpDir = join(blobs.root, TMP_DIR);
  for (const name of await readdirOrEmpty(tmpDir)) {
    const path = join(tmpDir, name);
    if (await old(path)) await rm(path, { force: true });
  }
  return { deleted, kept };
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}
