// Blob garbage collection (PLAN §2 "What lives elsewhere"). A blob lives while a `blob_refs` row
// names it: visual and image items reference theirs in the transaction that adds them. `gcBlobs`
// removes the rest once they're an hour old (a blob written for a refused or rolled-back item).
// Runs a few minutes after start and then every few hours, like snapshot GC.
import type { EngineCore } from "../engine/core.ts";
import { type Periodic, periodic } from "../engine/periodic.ts";
import { gcBlobs } from "../store/blobs.ts";

export const BLOB_GC = { firstAfterMs: 5 * 60_000, everyMs: 6 * 60 * 60_000 };

export const scheduleBlobGc = (core: EngineCore): Periodic =>
  periodic(core, "blob gc", BLOB_GC, () =>
    gcBlobs(core.ports.blobs, core.store, { now: () => core.ports.clock.now() }),
  );
