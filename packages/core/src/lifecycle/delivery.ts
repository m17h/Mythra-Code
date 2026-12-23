// Delivery: a field of the turn with its own monotonic machine (lifecycle.md §3).
import type { Delivery } from "@mythra/protocol";
import { ok, reject, type Step } from "./types.ts";

export type DeliveryEvent =
  /** `send.writeBegin`, persisted before any byte is written. */
  | { readonly type: "writeBegin" }
  /** Turn cancelled or billing refused before anything was sent. */
  | { readonly type: "abandonedUnsent" }
  /** Start ack, `turn.started`, any event for this `providerTurnId`, or completion. */
  | { readonly type: "accepted" }
  /** A provider error that proves non-acceptance (quirk-registered only). */
  | { readonly type: "provenNotAccepted" }
  /** `T_startAck`, a transport break, or engine death. */
  | { readonly type: "lost" }
  | { readonly type: "markDelivered" };

const TABLE: Partial<Record<Delivery, Partial<Record<DeliveryEvent["type"], Delivery>>>> = {
  notSent: { writeBegin: "inFlight", abandonedUnsent: "notSent" },
  inFlight: { accepted: "accepted", provenNotAccepted: "notSent", lost: "unknown" },
  unknown: {
    markDelivered: "accepted",
  },
};

export function reduceDelivery(state: Delivery, event: DeliveryEvent): Step<Delivery, never> {
  const to = TABLE[state]?.[event.type];
  return to === undefined ? reject("delivery", state, event.type) : ok(to);
}

/** I-D1: the only allowed edges. `notSent → notSent` is the "final" self-loop for cancelled turns. */
export const DELIVERY_EDGES: ReadonlySet<string> = new Set([
  "notSent>notSent",
  "notSent>inFlight",
  "inFlight>accepted",
  "inFlight>unknown",
  "inFlight>notSent",
  "unknown>accepted",
  "unknown>notSent",
]);
