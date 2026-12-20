// Clock, ids, OS notifications and process control: the engine's smallest ports.
import type { IdKind, IdOf, ThreadId } from "@mythra/protocol";
import type { VerifiedProcess } from "../../lifecycle/lease.ts";

export type { VerifiedProcess };

export interface ClockPort {
  now(): number;
  /** Arms a one-shot timer; returns its cancel function. */
  setTimer(ms: number, fn: () => void): () => void;
}

export interface IdPort {
  next<K extends IdKind>(kind: K): IdOf<K>;
}

export interface EngineNotification {
  kind: "request" | "deliveryUnknown" | "turnEnded";
  threadId: ThreadId;
  title: string;
  body: string;
}

/** OS notifications (the shell shows them). Fire and forget. */
export interface NotifyPort {
  notify(n: EngineNotification): void;
}

/** Process verification and tree kill (packages/exec, through mythra-spawn). Never by name. */
export interface ExecPort {
  isAlive(p: VerifiedProcess): Promise<boolean>;
  killTree(p: VerifiedProcess): Promise<void>;
}
