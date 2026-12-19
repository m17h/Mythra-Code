// The slice of the WebSocket API the client uses. The browser's and Node 22's global `WebSocket`
// both fit it; tests pass the in-memory fake from `@mythra/client/test-support`.

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

export const SOCKET_OPEN = 1;

/** Uses the platform `WebSocket`. Throws if there is none (Node before 22, or a bare worker). */
export const defaultSocketFactory: SocketFactory = (url) => {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => SocketLike }).WebSocket;
  if (!Ctor) throw new Error("mythra client: no global WebSocket; pass createSocket");
  return new Ctor(url);
};
