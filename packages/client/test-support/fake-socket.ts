// An in-memory WebSocket pair. Frames are delivered in order, each in its own microtask, and a
// close is delivered after the frames sent before it (like a clean WebSocket close).
import type { SocketLike } from "../src/socket.ts";

/** The engine's end of a fake socket. */
export interface ServerSocket {
  readonly isOpen: boolean;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onmessage: ((data: string) => void) | null;
  onclose: ((code: number, reason: string) => void) | null;
}

export function socketPair(): { client: SocketLike; server: ServerSocket } {
  let state: "connecting" | "open" | "closing" | "closed" = "connecting";
  const deliver = (fn: () => void) =>
    queueMicrotask(() => {
      if (state !== "closed") fn();
    });

  const shutdown = (code: number, reason: string) => {
    if (state === "closing" || state === "closed") return;
    state = "closing";
    queueMicrotask(() => {
      state = "closed";
      server.onclose?.(code, reason);
      client.onclose?.({ code, reason });
    });
  };

  const client: SocketLike = {
    get readyState() {
      return { connecting: 0, open: 1, closing: 2, closed: 3 }[state];
    },
    send(data) {
      if (state !== "open") return;
      deliver(() => server.onmessage?.(data));
    },
    close(code = 1000, reason = "") {
      shutdown(code, reason);
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };

  const server: ServerSocket = {
    get isOpen() {
      return state === "open";
    },
    send(data) {
      if (state !== "open") return;
      deliver(() => client.onmessage?.({ data }));
    },
    close(code = 1000, reason = "") {
      shutdown(code, reason);
    },
    onmessage: null,
    onclose: null,
  };

  queueMicrotask(() => {
    if (state !== "connecting") return;
    state = "open";
    client.onopen?.({});
  });
  return { client, server };
}
