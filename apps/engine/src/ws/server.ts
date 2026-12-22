// The WebSocket endpoint `GET /ws` on the engine's loopback HTTP server (protocol.md §1). Host and
// Origin are checked on the upgrade exactly like every other request (§1.1), then each connection
// gets a Session. The server counts clients (idle exit) and can close them all (E10, code 4009).
import type { Duplex } from "node:stream";
import {
  adapterFor,
  type EngineNotice,
  SUPPORTED_PROTOCOLS,
  type VisualCheckAsk,
  WIRE_LIMITS,
  WS_CLOSE_CODES,
} from "@mythra/protocol";
import type { EngineHttpServer } from "../bootstrap/index.ts";
import { Session } from "./session.ts";
import { refuse, upgrade, type WsSocket } from "./socket.ts";
import type { EngineBridge, HelloInfo, Transport, Versions, WsLimits } from "./types.ts";

export const DEFAULT_WS_LIMITS: WsLimits = {
  helloTimeoutMs: WIRE_LIMITS.helloTimeoutMs,
  maxInboundFrame: WIRE_LIMITS.maxInboundFrame,
  maxOutboundFrame: WIRE_LIMITS.maxOutboundFrame,
  maxOutboundBuffer: WIRE_LIMITS.maxOutboundBuffer,
  maxSubscriptions: WIRE_LIMITS.maxSubscriptions,
  maxRequestsPerSecond: WIRE_LIMITS.maxRequestsPerSecond,
  lowWaterBytes: 1024 * 1024,
  heartbeatMs: 30_000,
};

export const DEFAULT_VERSIONS: Versions = {
  supported: SUPPORTED_PROTOCOLS,
  adapterFor,
};

export interface WsServerOptions {
  http: EngineHttpServer;
  engine: EngineBridge;
  redeemTicket(ticket: string): boolean;
  hello: HelloInfo;
  versions?: Versions;
  limits?: Partial<WsLimits>;
  /** False while the engine is stopping: upgrades get 503 and a late `hello` gets 4009. */
  accepting(): boolean;
  log(message: string): void;
  /** Called whenever the number of connections changes (idle exit). */
  onClientsChanged?(count: number): void;
  /** Test seam: each upgraded raw socket, e.g. to cork it and play a stalled client. */
  onSocket?(socket: Duplex): void;
}

export interface WsServer {
  clients(): number;
  notice(n: EngineNotice): void;
  /** Asks every connected client for a picture of a page; returns how many were asked. */
  visualCheck(ask: VisualCheckAsk): number;
  /** Closes every connection with `code`; resolves once they're gone or after `timeoutMs`. */
  closeAll(code?: number, reason?: string, timeoutMs?: number): Promise<void>;
}

export const WS_PATH = "/ws";

export function attachWsServer(o: WsServerOptions): WsServer {
  const limits: WsLimits = { ...DEFAULT_WS_LIMITS, ...o.limits };
  const versions = o.versions ?? DEFAULT_VERSIONS;
  const live = new Map<Session, WsSocket>();
  const gone = new Set<() => void>();
  const changed = () => o.onClientsChanged?.(live.size);

  o.http.server.on("upgrade", (req, socket: Duplex, head: Buffer) => {
    socket.on("error", () => {});
    const path = (req.url ?? "/").split("?")[0];
    if (path !== WS_PATH || req.method !== "GET") return refuse(socket, 404, "Not Found");
    const denied = o.http.checkHostAndOrigin(req);
    if (denied === 421) return refuse(socket, 421, "Misdirected Request");
    if (denied === 403) return refuse(socket, 403, "Forbidden");
    if (!o.accepting()) return refuse(socket, 503, "Service Unavailable");

    let ws: WsSocket | null = null;
    const transport: Transport = {
      get open() {
        return ws?.open ?? false;
      },
      get buffered() {
        return ws?.buffered ?? 0;
      },
      send: (text) => ws?.send(text) ?? 0,
      close: (code, reason) => ws?.close(code, reason),
    };
    const session = new Session(transport, {
      engine: o.engine,
      redeemTicket: o.redeemTicket,
      hello: o.hello,
      versions,
      limits,
      accepting: o.accepting,
      log: o.log,
    });
    ws = upgrade(
      req,
      socket,
      head,
      { maxMessageBytes: limits.maxInboundFrame, heartbeatMs: limits.heartbeatMs },
      {
        text: (text) => session.onText(text),
        drain: () => session.onDrain(),
        closed: () => {
          session.onClosed();
          live.delete(session);
          changed();
          for (const done of gone) done();
        },
      },
    );
    if (!ws) {
      session.onClosed();
      return;
    }
    live.set(session, ws);
    o.onSocket?.(socket);
    changed();
  });

  return {
    clients: () => live.size,
    notice(n) {
      for (const session of live.keys()) session.notice(n);
    },
    visualCheck: (ask) => [...live.keys()].filter((session) => session.visualCheck(ask)).length,
    closeAll(code = WS_CLOSE_CODES.engineDraining, reason = "engine stopping", timeoutMs = 2_000) {
      if (live.size === 0) return Promise.resolve();
      return new Promise<void>((done) => {
        const check = () => {
          if (live.size > 0) return;
          clearTimeout(timer);
          gone.delete(check);
          done();
        };
        const timer = setTimeout(() => {
          gone.delete(check);
          for (const ws of live.values()) ws.terminate();
          done();
        }, timeoutMs);
        timer.unref();
        gone.add(check);
        for (const session of live.keys()) session.close(code, reason);
      });
    },
  };
}
