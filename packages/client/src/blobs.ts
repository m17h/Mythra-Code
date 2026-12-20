// Blob content over the engine connection (protocol.md §4.4 `blob.read`): image bytes and the
// content of visuals too large to ride in their item. Clients never read a blob by file path.
import type { MythraClient } from "./client.ts";

const PAGE = 4 * 1024 * 1024;

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Reads a whole blob, a page (≤ 4 MiB) at a time. */
export async function readBlob(
  client: Pick<MythraClient, "call">,
  digest: string,
): Promise<{ bytes: Uint8Array; mime: string }> {
  const parts: Uint8Array[] = [];
  let offset = 0;
  let size = Number.POSITIVE_INFINITY;
  let mime = "application/octet-stream";
  while (offset < size) {
    const r = await client.call("blob.read", { digest, offset, length: PAGE });
    const bytes = fromBase64(r.dataBase64);
    size = r.size;
    mime = r.mime;
    if (bytes.length === 0) break;
    parts.push(bytes);
    offset += bytes.length;
  }
  const all = new Uint8Array(offset);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return { bytes: all, mime };
}

/** A visual's content stored as a blob, as text. */
export async function readBlobText(
  client: Pick<MythraClient, "call">,
  digest: string,
): Promise<string> {
  return new TextDecoder().decode((await readBlob(client, digest)).bytes);
}
