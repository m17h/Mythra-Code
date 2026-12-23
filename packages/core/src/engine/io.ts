// What a thread step may ask of its actor once the step has committed. Steps never do provider I/O
// themselves; they register these calls with `tx.afterCommit`, so nothing happens for a rolled-back
// or duplicate transaction (lifecycle.md §1: effects run after commit).
import type { QueueEntryId, RequestAnswer, RequestId, TurnId, TurnInput } from "@mythra/protocol";
import type { TimerName } from "../lifecycle/types.ts";
import type { Store } from "../store/store.ts";
import type { WorkEnded } from "./finished-work.ts";
import type { EnginePorts } from "./ports.ts";

export interface ActorIo {
  readonly store: Store;
  readonly ports: EnginePorts;
  /** The engine-wide dispatch gate (lifecycle.md §4.3). */
  gateOpen(): boolean;
  /** Try to move the queued active turn forward (T2/T3). */
  kick(): void;
  /** Start provider I/O for a turn that just entered `starting`. */
  begin(turnId: TurnId): void;
  /** Interrupts the provider turn (I-T6: only the turn this session is running). */
  interrupt(): void;
  /** Closes the session and its process tree; the next send opens a new runtime generation. */
  dropSession(): void;
  armTimer(turnId: TurnId, timer: TimerName, ms: number): void;
  /** Steers a claimed queue entry into `turnId`, once, and records the outcome (Q13 → Q14–Q16). */
  steerQueued(entryId: QueueEntryId, turnId: TurnId, input: TurnInput): void;
  /** Delivers a claimed answer to the provider, once (R3 → R6/R7). */
  respond(requestId: RequestId, answer: RequestAnswer): void;
  /** This thread waits for the lease on `identity` (L6). */
  waitForLease(identity: string): void;
  /** The lease on `identity` was freed (L4): wake whoever waits. */
  wakeLeaseWaiters(identity: string): void;
  /** A line for the engine's own log. */
  log(message: string, err?: unknown): void;
  /** Something of the thread's ended: if its work is over, announce that once (finished-work.ts). */
  workEnded(ended: WorkEnded): void;
}
