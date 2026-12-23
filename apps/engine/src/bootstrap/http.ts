// The engine's loopback HTTP server (protocol.md §1). This layer owns the listener, the Host/Origin
// rules and bootstrap-secret auth. The WebSocket server (ws/server.ts) listens for `upgrade` on the
// same `http.Server`, calls `checkHostAndOrigin`, and redeems a ticket in `hello`.
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

// Importing `node:http` reads everything it exports, and its WebSocket loads all of undici: 17 ms of
// every start.
const { createServer } = process.getBuiltinModule("node:http");

export type Auth = "none" | "bootstrap";
export type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

export interface EngineHttpServer {
  readonly server: Server;
  /** `method` "*" matches any method on `path` (an exact method route wins). */
  route(method: string, path: string, auth: Auth, handler: Handler): void;
  /** Binds 127.0.0.1 on a random free port (never another interface: I-E3). */
  listen(): Promise<number>;
  port(): number;
  /** Status to answer with, or null when Host and Origin are acceptable. For WS upgrades too. */
  checkHostAndOrigin(req: IncomingMessage): 421 | 403 | null;
  close(): Promise<void>;
}

export interface HttpOptions {
  bootstrapSecret: string;
  /** Dev builds also accept the Vite dev server's origin. */
  dev: boolean;
  log?: (msg: string) => void;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);
const TAURI_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];
/** The Vite dev server's origin: port 5173, or the one `pnpm dev:ui --port` was given. */
const devOrigin = () => `http://localhost:${Number(process.env.MYTHRA_DEV_UI_PORT) || 5173}`;
const MAX_BODY = 64 * 1024;

export function createEngineHttpServer(options: HttpOptions): EngineHttpServer {
  const routes = new Map<string, { auth: Auth; handler: Handler }>();
  const secretHash = sha256(options.bootstrapSecret);
  let port = 0;

  const checkHostAndOrigin = (req: IncomingMessage): 421 | 403 | null => {
    if (!LOOPBACK_HOSTS.has(hostname(req.headers.host ?? ""))) return 421;
    const origin = req.headers.origin;
    if (origin === undefined) return null;
    const allowed = [...TAURI_ORIGINS, `http://127.0.0.1:${port}`, `http://localhost:${port}`];
    if (options.dev) allowed.push(devOrigin());
    return allowed.includes(origin) ? null : 403;
  };

  const server = createServer(async (req, res) => {
    const denied = checkHostAndOrigin(req);
    if (denied === 421) {
      res.shouldKeepAlive = false;
      return sendJson(res, 421, { error: "MISDIRECTED_REQUEST" });
    }
    if (denied === 403) return sendJson(res, 403, { error: "FORBIDDEN_ORIGIN" });

    const path = (req.url ?? "/").split("?")[0];
    const route = routes.get(`${req.method} ${path}`) ?? routes.get(`* ${path}`);
    if (!route) return sendJson(res, 404, { error: "NOT_FOUND" });
    if (route.auth === "bootstrap" && !bearerMatches(req, secretHash)) {
      return sendJson(res, 401, { error: "UNAUTHORIZED" });
    }
    try {
      await route.handler(req, res);
    } catch (e) {
      options.log?.(`http ${req.method} ${path} failed: ${(e as Error).message}`);
      if (!res.headersSent) sendJson(res, 500, { error: "INTERNAL" });
      else res.destroy();
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  return {
    server,
    route(method, path, auth, handler) {
      routes.set(`${method.toUpperCase()} ${path}`, { auth, handler });
    },
    listen() {
      return new Promise((done, fail) => {
        server.once("error", fail);
        server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
          server.off("error", fail);
          const address = server.address();
          port = typeof address === "object" && address ? address.port : 0;
          done(port);
        });
      });
    },
    port: () => port,
    checkHostAndOrigin,
    close() {
      return new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    },
  };
}

/** Always sends content-length; the spike's hand-written client tripped on chunked replies. */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
}

/** Reads a small JSON body; anything over 64 KiB or not JSON gives `undefined`. */
export async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return undefined;
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

function hostname(host: string): string {
  if (host.startsWith("[")) return host.slice(0, host.indexOf("]") + 1);
  const colon = host.indexOf(":");
  return colon === -1 ? host : host.slice(0, colon);
}

function bearerMatches(req: IncomingMessage, secretHash: Buffer): boolean {
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Bearer ")) return false;
  // Hash both sides so the comparison is constant-time and length-independent.
  return timingSafeEqual(sha256(header.slice("Bearer ".length)), secretHash);
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
