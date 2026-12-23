import type { Delivery } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { type DeliveryEvent, reduceDelivery } from "./delivery.ts";

describe("delivery machine (lifecycle.md §3)", () => {
  it.each<[Delivery, DeliveryEvent["type"], Delivery]>([
    ["notSent", "writeBegin", "inFlight"],
    ["notSent", "abandonedUnsent", "notSent"],
    ["inFlight", "accepted", "accepted"],
    ["inFlight", "provenNotAccepted", "notSent"],
    ["inFlight", "lost", "unknown"],
    ["unknown", "markDelivered", "accepted"],
  ])("%s --%s--> %s", (from, type, to) => {
    const step = reduceDelivery(from, { type } as DeliveryEvent);
    expect(step.ok && step.state).toBe(to);
  });

  it.each<[Delivery, DeliveryEvent["type"]]>([
    ["accepted", "lost"],
    ["accepted", "writeBegin"],
    ["unknown", "writeBegin"],
    ["notSent", "accepted"],
  ])("rejects %s --%s-- (I-D1)", (from, type) => {
    expect(reduceDelivery(from, { type } as DeliveryEvent).ok).toBe(false);
  });
});
