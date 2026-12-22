// Checks updater signatures the way every installed app does (minisign: Ed25519 over the file's
// BLAKE2b-512 hash), so nothing is published that installs would refuse.
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";

/** Tauri stores minisign's text files as one base64 string. */
const lines = (base64) => Buffer.from(base64, "base64").toString("utf8").split(/\r?\n/);

function publicKey(pubkey) {
  const raw = Buffer.from(lines(pubkey)[1] ?? "", "base64");
  if (raw.length !== 42 || raw.toString("latin1", 0, 2) !== "Ed") {
    throw new Error("not a minisign public key");
  }
  const jwk = { kty: "OKP", crv: "Ed25519", x: raw.subarray(10).toString("base64url") };
  return { id: raw.subarray(2, 10), key: createPublicKey({ key: jwk, format: "jwk" }) };
}

/**
 * What a signature says, once it's proven to come from `pubkey`. That covers its comment (the
 * version and file name), not the file: `verifyFile` does both.
 * @param {string} signature the text of a `.sig` file
 * @param {string} pubkey as in `plugins.updater.pubkey`
 */
export function readSignature(signature, pubkey) {
  const { id, key } = publicKey(pubkey);
  const [, sigLine = "", commentLine = "", globalLine = ""] = lines(signature);
  const raw = Buffer.from(sigLine, "base64");
  const comment = commentLine.replace(/^trusted comment: /, "");
  // "ED": prehashed, the only kind Tauri makes.
  if (raw.length !== 74 || raw.toString("latin1", 0, 2) !== "ED" || comment === commentLine) {
    throw new Error("not a minisign signature");
  }
  if (!raw.subarray(2, 10).equals(id)) throw new Error("signed with a different key");
  const bytes = raw.subarray(10);
  const signed = Buffer.concat([bytes, Buffer.from(comment)]);
  if (!verify(null, signed, key, Buffer.from(globalLine, "base64"))) {
    throw new Error("the signature's comment was changed");
  }
  const field = (name) => comment.split("\t").find((f) => f.startsWith(`${name}:`));
  return { bytes, key, version: field("version")?.slice("version:".length) };
}

/** Throws unless `signature` is `pubkey`'s signature of `file` as release `version`. */
export async function verifyFile(file, signature, pubkey, version) {
  const signed = readSignature(signature, pubkey);
  const hash = createHash("blake2b512");
  await pipeline(createReadStream(file), hash);
  if (!verify(null, hash.digest(), signed.key, signed.bytes)) {
    throw new Error("the file isn't the one that was signed");
  }
  if (signed.version !== version) {
    throw new Error(`signed as version ${signed.version ?? "(none)"}, not ${version}`);
  }
}
