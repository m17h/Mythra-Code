import { describe, expect, it } from "vitest";
import { rpcError } from "./errors.ts";
import { idKindOf, isId, makeId } from "./ids.ts";
import { paramsSchema } from "./registry.ts";
import { DeltaOp } from "./subscriptions.ts";
import { negotiateProtocol } from "./version.ts";

describe("negotiateProtocol", () => {
  it.each([
    { client: [3, 2], engine: [2, 3], want: 3 },
    { client: [2], engine: [2, 3], want: 2 },
    { client: [4], engine: [2, 3], want: null }, // newer client than engine: no guessing
    { client: [1], engine: [2, 3], want: null }, // older than N−1: "Update this device"
    { client: [2, 3.5], engine: [2, 3], want: 2 },
  ])("client $client vs engine $engine → $want", ({ client, engine, want }) => {
    expect(negotiateProtocol(client, engine)).toBe(want);
  });
});

describe("ids", () => {
  it("rejects a wrong prefix and unsafe bodies, and maps a prefix back to its kind", () => {
    expect(isId("ThreadId", "thr_01JFX0THREAD0000000000001")).toBe(true);
    expect(isId("ThreadId", "trn_01JFX0THREAD0000000000001")).toBe(false);
    expect(isId("ThreadId", "thr_../etc")).toBe(false);
    expect(idKindOf(makeId("ChildTaskId", "a1b2c3"))).toBe("ChildTaskId");
    expect(idKindOf("zzz_1")).toBeNull();
  });
});

describe("delta upserts", () => {
  const draft = {
    threadId: "thr_1",
    draftRev: 1,
    text: "hi",
    attachments: [],
    updatedAt: "2026-12-19T10:00:00.000Z",
    updatedBy: "local:hst_1",
  };

  it("validates the value against the entity named by ref.type", () => {
    expect(
      DeltaOp.safeParse({ op: "upsert", ref: { type: "draft", id: "thr_1" }, value: draft })
        .success,
    ).toBe(true);
    const wrong = DeltaOp.safeParse({
      op: "upsert",
      ref: { type: "turn", id: "trn_1" },
      value: draft,
    });
    expect(wrong.success).toBe(false);
  });

  it("rejects an unknown entity type", () => {
    expect(DeltaOp.safeParse({ op: "remove", ref: { type: "plan", id: "x" } }).success).toBe(false);
  });
});

describe("command envelope", () => {
  const args = { threadId: "thr_1" };

  it("requires a v4/v7 UUID command id and a non-negative expectRev", () => {
    const schema = paramsSchema("thread.releaseHold");
    const ok = { cmd: { id: "0193f2a4-7c1e-7001-8a5b-3c9d2e1f0a4b", expectRev: 3 }, args };
    expect(schema.safeParse(ok).success).toBe(true);
    expect(schema.safeParse({ args }).success).toBe(false);
    expect(schema.safeParse({ cmd: { id: "not-a-uuid" }, args }).success).toBe(false);
    expect(schema.safeParse({ ...ok, cmd: { ...ok.cmd, expectRev: -1 } }).success).toBe(false);
  });
});

describe("rpcError", () => {
  it("fills the numeric code and default retryability, and checks spec'd details", () => {
    expect(rpcError("DISK_FULL", "Disk full")).toEqual({
      code: 5002,
      message: "Disk full",
      data: { code: "DISK_FULL", retryable: true },
    });
    expect(() => rpcError("REVISION_CONFLICT", "stale", { details: { current: "7" } })).toThrow();
  });
});
