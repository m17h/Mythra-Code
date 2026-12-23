// The `/mcp` credentials (subagents.md §2.1): one bearer token per provider session binding
// (thread, session generation). Only sha256(token) is kept, in memory; the token itself is handed
// to the adapter in the session's MCP headers and is never logged, stored or put on argv. A token
// dies when its session closes, when the engine restarts (memory), or after 24 hours in which it
// wasn't used and its session started no turn.
import { createHash, randomBytes } from "node:crypto";
import type { engine } from "@mythra/core";

type AgentSessionProfile = engine.AgentSessionProfile;

export interface Credential extends AgentSessionProfile {
  /** Deepest children are not given `mythra_delegate` or `mythra_delegate_targets` (§6). */
  canDelegate: boolean;
}

interface Entry {
  cred: Credential;
  lastUsedWall: number;
  lastUsedMono: number;
}

export interface TokenRegistry {
  /** A fresh token for a session that's opening; `renew` restarts its idle time, `release` revokes it. */
  mint(p: AgentSessionProfile): { token: string; renew(): void; release(): void };
  /** The credential a bearer token stands for, or null (unknown, revoked or expired). */
  resolve(token: string): Credential | null;
  /** Revokes every token for a thread (archived or deleted). */
  revokeThread(threadId: string): void;
  readonly size: number;
}

export interface RegistryOptions {
  idleMs?: number;
  now?: () => number;
  monotonic?: () => number;
}

const DAY = 24 * 60 * 60 * 1000;
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export function createTokenRegistry(o: RegistryOptions = {}): TokenRegistry {
  const idleMs = o.idleMs ?? DAY;
  const now = o.now ?? Date.now;
  const mono = o.monotonic ?? (() => performance.now());
  const byHash = new Map<string, Entry>();

  /** Idle time is the larger of wall-clock and monotonic elapsed time (clock changes can't extend it). */
  const expired = (e: Entry) => Math.max(now() - e.lastUsedWall, mono() - e.lastUsedMono) > idleMs;

  const touch = (e: Entry) => {
    e.lastUsedWall = now();
    e.lastUsedMono = mono();
  };

  return {
    mint(p) {
      const token = randomBytes(32).toString("base64url");
      const hash = hashOf(token);
      const cred = { ...p, canDelegate: p.depth < p.maxDepth };
      const entry: Entry = { cred, lastUsedWall: now(), lastUsedMono: mono() };
      byHash.set(hash, entry);
      return { token, renew: () => touch(entry), release: () => void byHash.delete(hash) };
    },
    resolve(token) {
      if (!token) return null;
      const hash = hashOf(token);
      const e = byHash.get(hash);
      if (!e) return null;
      if (expired(e)) {
        byHash.delete(hash);
        return null;
      }
      touch(e);
      return e.cred;
    },
    revokeThread(threadId) {
      for (const [hash, e] of byHash) if (e.cred.threadId === threadId) byHash.delete(hash);
    },
    get size() {
      return byHash.size;
    },
  };
}

/** The bearer token from an `Authorization` header, or "". */
export function bearerOf(header: string | undefined): string {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m?.[1] ?? "";
}
