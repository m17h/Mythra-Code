// How the big tables keep their old documents (schema v17): packed, when that's smaller. SQLite calls
// these two functions itself, on the worker's thread, so every connection registers them
// (`registerPacking`). Compressed on its own, a short document saves little; the dictionary holds
// what they all share. Packed bytes start with the number of the dictionary they need.
//
// Worker-loadable: Node built-ins only.
import type { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";

/** Shorter documents save less than it costs to unpack them. */
const MIN_CHARS = 200;

/**
 * Dictionary 1. NEVER edit it: everything packed so far needs these exact bytes (a test holds their
 * digest). A better one gets the next number, beside this one. The likeliest text comes last, where
 * pointing to it is cheapest.
 */
export const DICTIONARY_1 = Buffer.from(
  [
    " because this should have been which would there are about before after without between only when",
    " I'll I've It's doesn't isn't can't Let me check the Now I need to Next, The tests pass and the",
    " error message function component default value configuration implementation change changed files",
    "\\n\\n### What changed\\n\\n- **\\n- `\\n1. \\n\\n| File | Change |\\n|---|---|\\n| `src/index.ts` | ",
    '\\n```\\n\\n```ts\\nimport { type } from \\"./\\nexport async function (): Promise<void> {\\n  const ',
    " = await \\n  if (!) return null;\\n    throw new Error(`\\n  }\\n  return \\n}\\n```\\n\\n```diff\\n--- a/",
    "\\n+++ b/\\n@@ -1,\\n-  \\n+  \\n```\\n\\n```bash\\npnpm check\\n```\\n\\n```tsx\\n```json\\n```python\\ndef ",
    "https://github.com/ .test.ts .tsx .json .md packages/ apps/ src/ node_modules/",
    '"usage":{"inputTokens":,"outputTokens":,"cachedInputTokens":,"reasoningTokens":,"estimatedCostUsd":',
    ',"baseSnapshotId":"snp_01","snapshotId":"snp_01","taskId":"tsk_01","tree":"","stats":{"files":,',
    '"insertions":,"deletions":},"files":[{"path":"","status":"modified","insertions":,"deletions":},',
    '{"path":"src/","status":"added","checkRunIds":[],"outcome":"completed","createdAt":"2026-',
    '","feedback":[{"itemId":"itm_01","text":"","attachments":[{"digest":"","size":,"mime":"image/png"}]',
    ',"type":"notice","notice":"info","text":"","type":"request","requestId":"req_01',
    ',"type":"report","report":{"type":"visual","kind":"html","title":"","content":"<!doctype html>',
    '<style>body{font:14px system-ui;margin:0;padding:}</style><div class=\\"\\"></div>","size":,"height":',
    '"type":"image","source":"screenshot","blob":{"digest":"',
    '{"id":"trn_01","rev":,"threadId":"thr_01","seq":,"input":{"text":""},"binding":{"provider":"codex",',
    '"model":"gpt-","effort":"high","permissionMode":"ask","accessLevel":"ask","authFingerprint":"',
    '{"provider":"claude","model":"claude-opus-5","effort":null,"permissionMode":"bypassPermissions",',
    '"accessLevel":"full","billing":"subscription","checkoutId":"cko_01","checkoutIdentity":"","isolated":',
    'false},"origin":"user","status":"completed","delivery":"accepted","stopRequested":false,"endReason":',
    '"completed","runtime":{"generation":1,"sessionId":"","providerTurnId":""},"startSnapshotId":"snp_01',
    '","endSnapshotId":"snp_01","receiptId":"rcp_01","startedAt":"2026-","endedAt":"2026-',
    '{"type":"user","turnId":"trn_01","text":"","attachments":[],"origin":"user","id":"itm_01',
    '{"type":"tool","turnId":"trn_01","tool":"edit","status":"done","title":"Edit ","paths":["',
    '{"type":"tool","turnId":"trn_01","tool":"read","status":"done","title":"Read ","paths":["',
    '{"type":"tool","turnId":"trn_01","tool":"command","status":"done","title":"","command":{"cmd":"git ',
    'pnpm ","cwd":"C:\\\\Users\\\\","exitCode":0},"outputId":"out_01","summary":"',
    '{"type":"reasoning","turnId":"trn_01","text":"**","streaming":false,"id":"itm_01',
    '{"type":"assistant","turnId":"trn_01","text":"","streaming":false,"id":"itm_01',
    '","threadId":"thr_01","seq":1,"at":"2026-12-23T10:00:00.000Z"}',
  ].join(""),
  "utf8",
);

const DICTIONARIES: Readonly<Record<number, Buffer>> = { 1: DICTIONARY_1 };
const CURRENT = 1;
/** Instead of a dictionary's number: the bytes that follow aren't packed. */
const PLAIN = 0;

/** The packed bytes, or none when they'd hardly be smaller. */
export function pack(text: string): Uint8Array {
  if (text.length < MIN_CHARS) return new Uint8Array();
  const packed = deflateRawSync(text, { dictionary: DICTIONARIES[CURRENT] as Buffer });
  if (packed.length > Buffer.byteLength(text) * 0.9) return new Uint8Array();
  return Buffer.concat([Buffer.of(CURRENT), packed]);
}

export function unpack(packed: Uint8Array): string {
  return unpackBytes(packed).toString("utf8");
}

/** Any bytes, packed when that's smaller and as they are (after `PLAIN`) when it isn't. */
export function packBytes(bytes: Uint8Array): Uint8Array {
  const packed = deflateRawSync(bytes, { dictionary: DICTIONARIES[CURRENT] as Buffer });
  return packed.length < bytes.length
    ? Buffer.concat([Buffer.of(CURRENT), packed])
    : Buffer.concat([Buffer.of(PLAIN), bytes]);
}

export function unpackBytes(packed: Uint8Array): Buffer {
  const [first] = packed;
  const rest = packed.subarray(1);
  if (first === PLAIN) return Buffer.from(rest);
  const dictionary = DICTIONARIES[first as number];
  if (!dictionary) throw new Error(`packed with unknown dictionary ${first}`);
  return inflateRawSync(rest, { dictionary });
}

export function registerPacking(db: DatabaseSync): void {
  const pure = { deterministic: true };
  db.function("mythra_pack", pure, (text) => pack(String(text)));
  db.function("mythra_unpack", pure, (packed) => unpack(packed as Uint8Array));
}
