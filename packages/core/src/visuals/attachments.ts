// Images the user attaches to a message (protocol.md §4.3 `blob.put`, §5.5a). An upload is checked
// by its bytes (PNG, JPEG, GIF or WebP; never SVG) and stored once, by its sha256, so a retried
// upload can't make a second copy. Whatever holds an attachment holds its blob: a draft, a queue
// entry and a turn each reference theirs in `blob_refs` in the same transaction, and the image
// items shown after the user's message reference them as items do. Blob GC keeps a blob as long
// as any of them does; an upload nothing references is collected after the GC's grace period.
import { Buffer } from "node:buffer";
import {
  ATTACHMENT_LIMITS,
  type BlobRef,
  ImageMime,
  type Item,
  type ProviderId,
  type TurnId,
  type TurnInput,
  type TurnOrigin,
} from "@mythra/protocol";
import type { TurnImage } from "@mythra/provider-kit";
import { EngineError } from "../engine/errors.ts";
import type { EnginePorts } from "../engine/ports.ts";
import type { Tx } from "../engine/tx.ts";
import type { ThreadStep } from "../engine/view.ts";
import { type BlobStore, blobRef, blobUnref } from "../store/blobs.ts";
import { addMediaItem } from "./media.ts";
import { sniffImage } from "./sniff.ts";

/** `blob_refs.owner_type` for each holder of an attachment. */
export const ATTACHMENT_OWNER = {
  draft: "draft",
  queueEntry: "queueEntry",
  turn: "turn",
} as const;
type Owner = (typeof ATTACHMENT_OWNER)[keyof typeof ATTACHMENT_OWNER];

/** Enough of the file to tell its type; the whole file is read only to send it. */
const SNIFF_BYTES = 64 * 1024;
const NAME_CHARS = 200;
const MB = ATTACHMENT_LIMITS.imageBytes / (1024 * 1024);

const refused = (message: string) => new EngineError("INVALID_PARAMS", message);
const tooLarge = (name: string) =>
  new EngineError("TOO_LARGE", `${name} is over ${MB} MB, the most one attached image can be.`);

/** `blob.put`: checks the bytes are a raster image within the limit, then stores them once. */
export async function putAttachment(
  blobs: BlobStore,
  a: { name: string; dataBase64: string },
): Promise<BlobRef> {
  const name = a.name.trim().slice(0, NAME_CHARS) || "image";
  const bytes = Buffer.from(a.dataBase64, "base64");
  if (bytes.byteLength > ATTACHMENT_LIMITS.imageBytes) throw tooLarge(name);
  const image = sniffImage(bytes);
  if (!image) throw refused(`${name} isn't a PNG, JPEG, GIF or WebP image.`);
  const stored = await blobs.put(bytes);
  return { digest: stored.digest, size: stored.size, mime: image.mime, name };
}

/**
 * A message's attachments as the engine vouches for them: each one a stored raster image within
 * the limit, with its MIME type and size read from the file, never taken from the client.
 */
export async function verifyAttachments(
  blobs: BlobStore,
  refs: readonly BlobRef[] | undefined,
): Promise<BlobRef[]> {
  if (!refs?.length) return [];
  if (refs.length > ATTACHMENT_LIMITS.perMessage) {
    throw refused(`A message can carry ${ATTACHMENT_LIMITS.perMessage} images at most.`);
  }
  const out: BlobRef[] = [];
  for (const ref of refs) {
    const name = ref.name ?? "An attached image";
    const r = await blobs.readRange(ref.digest, 0, SNIFF_BYTES).catch(() => null);
    if (!r) throw refused(`${name} isn't on this host any more. Attach it again.`);
    if (r.size > ATTACHMENT_LIMITS.imageBytes) throw tooLarge(name);
    const image = sniffImage(r.data);
    if (!image) throw refused(`${name} isn't a PNG, JPEG, GIF or WebP image.`);
    out.push({ digest: ref.digest, size: r.size, mime: image.mime, ...nameOf(ref) });
  }
  return out;
}

/** The input with its attachments verified (`verifyAttachments`); an input without any as given. */
export async function verifyInput<T extends TurnInput | undefined>(
  blobs: BlobStore,
  input: T,
): Promise<T> {
  if (!input?.attachments?.length) return input;
  return { ...input, attachments: await verifyAttachments(blobs, input.attachments) };
}

/** Images go only to a provider that says it reads them (the UI reads the same capability). */
export function requireImages(
  ports: EnginePorts,
  provider: ProviderId,
  input: TurnInput | undefined,
): void {
  if (!input?.attachments?.length) return;
  const info = ports.providers.info(provider);
  if (info?.capabilities.images) return;
  throw new EngineError(
    "CAPABILITY_UNSUPPORTED",
    `${info?.displayName ?? provider} can't read images. Remove them or pick another agent.`,
  );
}

/** Makes `owner` hold its attachments (dropping what it held before when `replace`). */
export function holdAttachments(
  tx: Tx,
  owner: { type: Owner; id: string },
  refs: readonly BlobRef[] | undefined,
  at: string,
  o: { replace?: boolean } = {},
): void {
  if (o.replace) tx.write(blobUnref(owner.type, owner.id));
  for (const r of refs ?? []) tx.write(blobRef(r.digest, owner.type, owner.id, at, r.mime));
}

/**
 * The user's message in the timeline: the `user` item, then one `image` item per attachment from
 * the same blob (protocol §5.5a, source `attachment`), each referencing it like any image item.
 */
export function addUserMessage(
  s: ThreadStep,
  m: { turnId: TurnId; input: TurnInput; origin: TurnOrigin },
  itemId?: Item["id"],
): Item {
  const { text, attachments = [], feedback } = m.input;
  const item = s.addItem(
    {
      type: "user",
      turnId: m.turnId,
      text,
      attachments: [...attachments],
      ...(feedback?.length ? { feedback } : {}),
      origin: m.origin,
    },
    itemId,
  );
  for (const blob of attachments) {
    const mime = ImageMime.safeParse(blob.mime);
    if (!mime.success) continue;
    addMediaItem(s, m.turnId, {
      image: { source: "attachment", blob, image: { mime: mime.data }, title: blob.name },
    });
  }
  return item;
}

/**
 * The attachments' bytes for the provider, read and checked again just before the send. Throws
 * when one is gone or isn't an image any more; the caller fails the turn as never sent.
 */
export async function readTurnImages(
  blobs: BlobStore,
  refs: readonly BlobRef[] | undefined,
): Promise<TurnImage[]> {
  const out: TurnImage[] = [];
  for (const ref of refs ?? []) {
    const name = ref.name ?? "An attached image";
    const bytes = await blobs.read(ref.digest).catch(() => null);
    if (!bytes) throw new Error(`${name} isn't on this host any more; nothing was sent.`);
    const image = bytes.byteLength <= ATTACHMENT_LIMITS.imageBytes ? sniffImage(bytes) : null;
    if (!image) throw new Error(`${name} can't be sent as an image; nothing was sent.`);
    out.push({ mime: image.mime, dataBase64: bytes.toString("base64"), ...nameOf(ref) });
  }
  return out;
}

const nameOf = (ref: BlobRef) => (ref.name === undefined ? {} : { name: ref.name });
