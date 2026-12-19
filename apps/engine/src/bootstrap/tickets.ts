// Single-use connection tickets (protocol.md §1.1). The shell trades the bootstrap secret for a
// ticket and hands only the ticket to the webview; the WS `hello` redeems it. A ticket is good once,
// for 60 s. The store keeps hashes, so a lookup never compares the secret value itself.
import { createHash, randomBytes } from "node:crypto";
import type { TicketResponse } from "@mythra/protocol";

export const TICKET_TTL_MS = 60_000;

export interface TicketStore {
  issue(): TicketResponse;
  /** True exactly once per issued, unexpired ticket. */
  redeem(ticket: string): boolean;
  size(): number;
}

export function createTicketStore(
  options: { ttlMs?: number; now?: () => number } = {},
): TicketStore {
  const ttlMs = options.ttlMs ?? TICKET_TTL_MS;
  const now = options.now ?? Date.now;
  const live = new Map<string, number>(); // sha256(ticket) -> expiresAt

  const purge = () => {
    const t = now();
    for (const [key, expiresAt] of live) if (expiresAt <= t) live.delete(key);
  };

  return {
    issue() {
      purge();
      const ticket = randomBytes(32).toString("base64url");
      const expiresAt = now() + ttlMs;
      live.set(hash(ticket), expiresAt);
      return { ticket, expiresAt: new Date(expiresAt).toISOString() };
    },
    redeem(ticket) {
      const key = hash(ticket);
      const expiresAt = live.get(key);
      live.delete(key);
      return expiresAt !== undefined && expiresAt > now();
    },
    size() {
      purge();
      return live.size;
    },
  };
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
