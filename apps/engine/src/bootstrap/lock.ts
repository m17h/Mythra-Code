// The engine singleton (lifecycle.md E1/E2, 0001 §2.6).
//
// Node has no LockFileEx/flock, so the OS lock is an exclusive named pipe: libuv binds pipes with
// FILE_FLAG_FIRST_PIPE_INSTANCE, a second engine gets EADDRINUSE, and Windows frees the pipe when
// the owner dies, so a crash never wedges the next start. Elsewhere it is a Unix socket, and a
// socket nobody answers on is stale and replaced.
//
// The pipe's default DACL lets other local accounts connect, so it never serves anything secret:
// only the owner's PID. A connection also tells the owner to re-publish `engine.json` if someone
// deleted it, because `engine.json` is a cache and the pipe is the truth.
import { unlinkSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";

export type LockResult =
  { ok: true; release: () => Promise<void> } | { ok: false; ownerPid: number | null };

export interface LockOptions {
  /** Called when another process connects (a losing engine, or a probe). */
  onPeer?: () => void;
  platform?: NodeJS.Platform;
}

export async function acquireEngineLock(
  address: string,
  options: LockOptions = {},
): Promise<LockResult> {
  const platform = options.platform ?? process.platform;
  const server = createServer((socket) => {
    socket.on("error", () => {});
    try {
      options.onPeer?.();
    } finally {
      socket.end(JSON.stringify({ pid: process.pid }));
    }
  });

  const first = await listen(server, address);
  if (first === "ok") return { ok: true, release: () => close(server) };
  if (first !== "EADDRINUSE") throw new Error(`engine lock: cannot listen on ${address}: ${first}`);

  const owner = await askOwner(address);
  if (owner.alive) return { ok: false, ownerPid: owner.pid };
  // Only a socket file can be stale; a pipe vanishes with its owner.
  if (platform === "win32") return { ok: false, ownerPid: null };
  try {
    unlinkSync(address);
  } catch {}
  const second = await listen(server, address);
  if (second === "ok") return { ok: true, release: () => close(server) };
  return { ok: false, ownerPid: null };
}

function listen(server: Server, address: string): Promise<"ok" | string> {
  return new Promise((done) => {
    const onError = (e: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      done(e.code ?? e.message);
    };
    const onListening = () => {
      server.off("error", onError);
      done("ok");
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(address);
  });
}

function close(server: Server): Promise<void> {
  return new Promise((done) => server.close(() => done()));
}

/** Connect to the current owner and read its PID. Bounded: a hung owner counts as alive. */
export function askOwner(
  address: string,
  timeoutMs = 2_000,
): Promise<{ alive: boolean; pid: number | null }> {
  return new Promise((done) => {
    let text = "";
    let settled = false;
    const finish = (alive: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      let pid: number | null = null;
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object" && "pid" in parsed) {
          pid = typeof parsed.pid === "number" ? parsed.pid : null;
        }
      } catch {}
      done({ alive, pid });
    };
    const socket = connect(address);
    const timer = setTimeout(() => finish(true), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("data", (d: string) => {
      text += d;
    });
    socket.on("end", () => finish(true));
    socket.on("error", (e: NodeJS.ErrnoException) => {
      // ECONNREFUSED / ENOENT: nobody owns it. Anything else: assume the owner is alive.
      finish(!(e.code === "ECONNREFUSED" || e.code === "ENOENT"));
    });
  });
}
