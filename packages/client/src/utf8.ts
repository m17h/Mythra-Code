// Output offsets on the wire count UTF-8 bytes (the engine decodes whole characters only), while
// JavaScript strings count UTF-16 units. These helpers convert between the two without encoding
// whole buffers: each walks only the characters it is asked about.

/** UTF-8 bytes of one UTF-16 unit at `i` (a surrogate pair counts 4 at its high half, 0 at its low). */
function unitBytes(s: string, i: number): number {
  const c = s.charCodeAt(i);
  if (c < 0x80) return 1;
  if (c < 0x800) return 2;
  if (c >= 0xd800 && c <= 0xdbff) {
    const next = s.charCodeAt(i + 1);
    return next >= 0xdc00 && next <= 0xdfff ? 4 : 3;
  }
  if (c >= 0xdc00 && c <= 0xdfff) {
    const prev = s.charCodeAt(i - 1);
    return prev >= 0xd800 && prev <= 0xdbff ? 0 : 3;
  }
  return 3;
}

/** The length of `s` in UTF-8 bytes. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) n += unitBytes(s, i);
  return n;
}

/** `s` without its first `bytes` UTF-8 bytes (never splitting a character). */
export function dropUtf8Prefix(s: string, bytes: number): string {
  if (bytes <= 0) return s;
  let n = 0;
  let i = 0;
  while (i < s.length && n < bytes) {
    n += unitBytes(s, i);
    i++;
  }
  // Never leave half a surrogate pair at the front.
  if (i < s.length && unitBytes(s, i) === 0) i++;
  return s.slice(i);
}

/** The last `bytes` UTF-8 bytes of `s` (never splitting a character). */
export function utf8Suffix(s: string, bytes: number): string {
  if (bytes <= 0) return "";
  let n = 0;
  let i = s.length;
  while (i > 0 && n < bytes) {
    i--;
    const b = unitBytes(s, i);
    // The low half of a pair counts 0; its high half carries the 4.
    n += b;
  }
  if (i > 0 && unitBytes(s, i) === 0) i--;
  return s.slice(i);
}
