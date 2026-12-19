// Version adapters (protocol.md §2). The engine speaks N and N−1. When N is bumped, add
// `downgrade/v<N-1>.ts` exporting a VersionAdapter, register it below, and keep the old wire fixtures
// under `fixtures/v<N-1>/`; the fixture test then checks them against the current schemas.
import { PROTOCOL_VERSION } from "../version.ts";

export interface VersionAdapter {
  /** Rewrites params from a client on this older version into version N. */
  upgradeParams(method: string, params: unknown): unknown;
  /** Rewrites a version-N result for a client on this older version. */
  downgradeResult(method: string, result: unknown): unknown;
  /** Rewrites version-N notification params for a client on this older version. */
  downgradeNotification(method: string, params: unknown): unknown;
}

const identity: VersionAdapter = {
  upgradeParams: (_method, params) => params,
  downgradeResult: (_method, result) => result,
  downgradeNotification: (_method, params) => params,
};

/** Adapters keyed by the older version they serve. Empty while N = 1. */
export const VERSION_ADAPTERS: Readonly<Record<number, VersionAdapter>> = {};

/** The adapter for a negotiated version: identity for N, the registered one for N−1. */
export function adapterFor(version: number): VersionAdapter {
  if (version === PROTOCOL_VERSION) return identity;
  const adapter = VERSION_ADAPTERS[version];
  if (!adapter || version !== PROTOCOL_VERSION - 1) {
    throw new Error(`protocol ${version} is not supported (this build speaks ${PROTOCOL_VERSION})`);
  }
  return adapter;
}
