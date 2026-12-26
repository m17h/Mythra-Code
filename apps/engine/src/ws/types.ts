// What a WebSocket session needs from the engine, the server and the socket.
import type { engine as core } from "@mythra/core";
import type { EngineCapability, HostId, VersionAdapter } from "@mythra/protocol";

/** What the session needs from the engine. */
export type EngineBridge = Pick<core.Engine, "dispatch" | "subscribe">;

export interface HelloInfo {
  version: string;
  instanceId: string;
  hostId: HostId;
  hostName: string;
  platform: "win32" | "darwin";
  doNotTrack?: boolean;
  capabilities: EngineCapability[];
}

export interface WsLimits {
  helloTimeoutMs: number;
  maxInboundFrame: number;
  maxOutboundFrame: number;
  /** Over this, the connection is closed with 4008 (slow consumer). */
  maxOutboundBuffer: number;
  maxSubscriptions: number;
  maxRequestsPerSecond: number;
  /** Subscriptions are pumped only while the socket has less than this unflushed. */
  lowWaterBytes: number;
  heartbeatMs: number;
}

export interface Versions {
  /** What this engine speaks, oldest first. */
  supported: readonly number[];
  adapterFor(version: number): VersionAdapter;
}

/** The socket as the session sees it. */
export interface Transport {
  readonly open: boolean;
  readonly buffered: number;
  send(text: string): number;
  close(code: number, reason: string): void;
}
