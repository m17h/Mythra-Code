// The "Continue on <account>" offer (M3.38, decisions/0013): only another signed-in account on a
// plan with room is offered; one at its own limit, signed out or paid by a key never is.
import type { EntityOf } from "@mythra/client";
import { describe, expect, it } from "vitest";
import { atLimit, continueTargets } from "./accounts.ts";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const auth = (billing: string) => ({ billing, label: "x", fingerprint: "f" });
const account = (id: string, o: { status?: string; billing?: string } = {}) => ({
  id,
  name: id,
  main: id === "main",
  default: id === "main",
  status: o.status ?? "ready",
  auth: auth(o.billing ?? "subscription"),
});
const provider = {
  id: "claude",
  accounts: [
    account("main"),
    account("work"),
    account("full"),
    account("out", { status: "signedOut" }),
    account("keyed", { billing: "apiKey" }),
  ],
} as unknown as EntityOf<"provider">;
const limit = (account: string | undefined, usedPercent: number, resetsAt?: string) => ({
  provider: "claude",
  account,
  usedPercent,
  resetsAt: resetsAt ?? null,
});

describe("continue on another account", () => {
  it("offers only another signed-in account on a plan with room", () => {
    const limits = [
      limit(undefined, 100, "2026-12-21T14:00:00Z"),
      limit("full", 100, "2026-12-21T13:00:00Z"),
      limit("work", 80, "2026-12-21T13:00:00Z"),
    ];
    expect(continueTargets(provider, "main", limits, NOW).map((a) => a.id)).toEqual(["work"]);
    expect(atLimit(limits, "claude", "main", NOW)).toBe(true);
    // Once the full account's window resets, it has room again.
    const later = Date.parse("2026-12-21T13:30:00Z");
    expect(continueTargets(provider, "main", limits, later).map((a) => a.id)).toEqual([
      "work",
      "full",
    ]);
  });

  it("counts another provider's limits for nothing", () => {
    const other = [{ ...limit("work", 100, "2026-12-21T13:00:00Z"), provider: "codex" }];
    expect(continueTargets(provider, "main", other, NOW).map((a) => a.id)).toEqual([
      "work",
      "full",
    ]);
  });
});
