// Images a provider produced or looked at (decisions/0007): a generated picture, a screenshot or an
// image a tool returned, an image file the agent viewed. Each becomes an image item of the turn,
// stored as a blob. Bytes from the wire are checked like any other; a path is read only when its
// real path is inside the thread's checkout. An image that can't be shown is skipped, never fatal,
// and the turn says so once.
import { readFile } from "node:fs/promises";
import { type Turn, type TurnId, VISUAL_LIMITS } from "@mythra/protocol";
import type { EventOf } from "@mythra/provider-kit";
import type { ActorIo } from "../engine/io.ts";
import { type ThreadStep, workDir } from "../engine/view.ts";
import { addMediaItem, overTurnLimit, type StoredImage, storeImage, turnUsage } from "./media.ts";
import { checkReadablePath } from "./paths.ts";

/** The part of the pipeline's TurnStream this needs. */
export interface ImageStream {
  readonly turnId: TurnId;
  readonly images: Set<string>;
  imageSkipNoticed: boolean;
}

export interface ImageHost {
  readonly io: ActorIo;
  step(fn: (s: ThreadStep) => unknown): Promise<unknown>;
}

const base64Bytes = (b64: string) => Math.floor((b64.replace(/[\s=]/g, "").length * 3) / 4);

async function load(
  io: ActorIo,
  s: ThreadStep,
  image: EventOf<"image">["image"],
): Promise<StoredImage> {
  const blobs = io.ports.blobs;
  if (image.kind === "base64") {
    if (base64Bytes(image.data) > VISUAL_LIMITS.imageBytes) {
      return { ok: false, message: `it is over the ${VISUAL_LIMITS.imageBytes}-byte limit` };
    }
    return storeImage(blobs, Buffer.from(image.data, "base64"));
  }
  const dir = workDir(s.view);
  const check = await checkReadablePath(image.path, {
    base: dir,
    roots: [dir],
    maxBytes: VISUAL_LIMITS.imageBytes,
  });
  if (!check.ok) return { ok: false, message: check.message };
  return storeImage(blobs, await readFile(check.real));
}

export async function providerImage(
  host: ImageHost,
  stream: ImageStream,
  ev: EventOf<"image">,
  activate: (s: ThreadStep) => Promise<Turn | null>,
): Promise<void> {
  if (stream.images.has(ev.itemId)) return;
  stream.images.add(ev.itemId);
  const io = host.io;
  const noticed = await host.step(async (s): Promise<boolean> => {
    if (!(await activate(s))) return false;
    // Reading the file and storing the blob are repeatable, so a re-run step is harmless.
    const stored = await load(io, s, ev.image).catch(
      (err): StoredImage => ({ ok: false, message: (err as Error).message }),
    );
    const problem = stored.ok
      ? overTurnLimit(await turnUsage(io.store, stream.turnId), stored.blob.size)
      : `it couldn't be read: ${stored.message}`;
    if (!stored.ok || problem) {
      if (stream.imageSkipNoticed) return false;
      s.addItem({
        type: "notice",
        turnId: stream.turnId,
        notice: "info",
        text: `Mythra didn't show an image from this turn: ${problem}`,
      });
      return true;
    }
    addMediaItem(s, stream.turnId, {
      image: {
        source: ev.source,
        blob: stored.blob,
        image: stored.image,
        alt: ev.alt,
        caption: ev.caption,
      },
    });
    return false;
  });
  if (noticed) stream.imageSkipNoticed = true;
}
