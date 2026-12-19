// Protocol version and compatibility (protocol.md §2). N is bumped only by removals or changes of
// meaning; additive changes (new optional fields, methods, topics, entity types, enum members) keep N.

export const PROTOCOL_VERSION = 1;

/** The oldest version this build still speaks. Never more than one behind (N−1). */
export const MIN_PROTOCOL_VERSION = Math.max(1, PROTOCOL_VERSION - 1);

/** What the engine advertises in `/health` and `PROTOCOL_UNSUPPORTED` details, oldest first. */
export const SUPPORTED_PROTOCOLS: readonly number[] = Array.from(
  { length: PROTOCOL_VERSION - MIN_PROTOCOL_VERSION + 1 },
  (_, i) => MIN_PROTOCOL_VERSION + i,
);

/** What a client built from this package offers in `hello.protocols`, newest first. */
export const CLIENT_PROTOCOLS: readonly number[] = [...SUPPORTED_PROTOCOLS].reverse();

export function isSupportedProtocol(version: number): boolean {
  return SUPPORTED_PROTOCOLS.includes(version);
}

/**
 * `max(common(client, engine))`, or null when there is none (the engine then answers
 * `PROTOCOL_UNSUPPORTED` and closes with 4003; the client shows "Update this device").
 */
export function negotiateProtocol(
  clientProtocols: readonly number[],
  engineProtocols: readonly number[] = SUPPORTED_PROTOCOLS,
): number | null {
  let best: number | null = null;
  for (const v of clientProtocols) {
    if (Number.isInteger(v) && engineProtocols.includes(v) && (best === null || v > best)) best = v;
  }
  return best;
}
