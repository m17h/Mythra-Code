// The engine's HTTP endpoints next to `/ws`, and `engine.json` (protocol.md §1).
import { z } from "zod";
import { EngineState } from "./entities/engine.ts";
import { Iso } from "./primitives.ts";

/** `GET /health`. No user data. */
export const HealthResponse = z.object({
  app: z.literal("mythra-engine"),
  version: z.string(),
  protocols: z.array(z.int().positive()),
  instanceId: z.string(),
  pid: z.int().positive(),
  state: EngineState,
});
export type HealthResponse = z.infer<typeof HealthResponse>;

/** `POST /auth/ticket` (bootstrap secret). Single use, 60 s. */
export const TicketResponse = z.object({ ticket: z.string().min(1), expiresAt: Iso });
export type TicketResponse = z.infer<typeof TicketResponse>;

/** `POST /admin/drain` (bootstrap secret) → 202. */
export const DrainRequest = z.object({ mode: z.enum(["wait", "stop"]) });
export type DrainRequest = z.infer<typeof DrainRequest>;

/**
 * `GET /admin/status` (bootstrap secret): what tray Quit needs to decide whether to ask first.
 * `activeWork` counts what a drain(wait) would wait for (lifecycle.md E9): turns starting, running
 * or stopping, running checks and live Run sessions. `openRequests` counts the questions and approvals
 * that running turns wait on.
 */
export const AdminStatus = z.object({
  state: EngineState,
  activeWork: z.int().min(0),
  openRequests: z.int().min(0),
});
export type AdminStatus = z.infer<typeof AdminStatus>;

/** `~/.mythra/code/engine.json`, readable only by the user. Never sent to a webview. */
export const EngineJson = z.object({
  pid: z.int().positive(),
  processStartedAt: Iso,
  exePath: z.string(),
  port: z.int().min(1).max(65535),
  version: z.string(),
  protocols: z.array(z.int().positive()),
  /** New per engine start. */
  instanceId: z.string(),
  /** 32 random bytes, base64url. */
  bootstrapSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export type EngineJson = z.infer<typeof EngineJson>;
