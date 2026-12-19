// Command payload hashing and watermarks (protocol.md §3.1, §4.1).
import { createHash } from "node:crypto";

/**
 * JSON with object keys sorted at every level and `undefined` members dropped, so two payloads that
 * mean the same thing hash the same whatever order their keys arrived in.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : sortKeys(v)));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** `sha256(canonicalJson({method, args, expectRev}))`, the receipt's `payloadHash`. */
export function commandPayloadHash(method: string, args: unknown, expectRev?: number): string {
  return sha256Hex(canonicalJson({ method, args, expectRev }));
}

/** `<instanceId>.<changeSeq>`. Opaque to clients; only the engine parses it. */
export function formatWatermark(instanceId: string, seq: number): string {
  return `${instanceId}.${seq}`;
}

export function parseWatermark(w: string): { instanceId: string; seq: number } | null {
  const dot = w.lastIndexOf(".");
  if (dot <= 0) return null;
  const seq = Number(w.slice(dot + 1));
  if (!Number.isSafeInteger(seq) || seq < 0) return null;
  return { instanceId: w.slice(0, dot), seq };
}
