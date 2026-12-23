// The copies taken before a migration (migrate.ts) are as big as the database, and up to three stay.
// Nothing opens them but a person who needs one, so once the engine runs they're kept gzipped, about
// half the size.
import { createReadStream, createWriteStream, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { BACKUP_SUFFIX, PACKED_SUFFIX, PARTIAL_SUFFIX } from "./migrate.ts";

/** Gzips every copy in `dir` that isn't yet. Each is replaced once its packed one is whole. */
export async function packBackups(dir: string, stopping: () => boolean): Promise<void> {
  for (const name of names(dir)) {
    if (!name.endsWith(BACKUP_SUFFIX)) continue;
    const path = join(dir, name);
    const partial = `${path}${PARTIAL_SUFFIX}`;
    async function* untilStopped(source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        if (stopping()) return;
        yield chunk;
      }
    }
    await pipeline(
      createReadStream(path, { highWaterMark: 1024 * 1024 }),
      untilStopped,
      createGzip(),
      createWriteStream(partial, { flush: true }),
    );
    if (stopping()) {
      rmSync(partial, { force: true });
      return;
    }
    renameSync(partial, `${path}${PACKED_SUFFIX}`);
    rmSync(path, { force: true });
  }
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return []; // nothing was ever migrated
  }
}
