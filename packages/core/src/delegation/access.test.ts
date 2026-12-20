// The parent's answer ceiling (decisions/0006 §3): a parent agent never allows its child more than
// it may do itself. Table test of the pure rules; the MCP path is covered in apps/engine.
import type { AccessLevel, Request, RequestAnswer } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { type ApprovalAction, answerRefusal, parentMayAllow } from "./access.ts";

type Row = [AccessLevel, AccessLevel, ApprovalAction, "allow" | "allowForTask", boolean];

const ROWS: Row[] = [
  // parent, child, action, decision, allowed
  ["readOnly", "readOnly", "command", "allow", false],
  ["ask", "ask", "command", "allow", true],
  ["ask", "ask", "command", "allowForTask", false],
  ["autoEdit", "ask", "command", "allowForTask", true],
  ["ask", "full", "command", "allow", false], // Morgan raised the child above its parent (F19)
  ["autoEdit", "autoEdit", "outsideCheckout", "allow", false],
  ["full", "full", "outsideCheckout", "allowForTask", true],
];

const request = (action: ApprovalAction): Pick<Request, "prompt" | "options"> => ({
  prompt: { kind: "approval", action, title: "Run it" },
  options: [
    { id: "y", label: "Allow", kind: "allow" },
    { id: "s", label: "Allow for this task", kind: "allowSession" },
    { id: "n", label: "Deny", kind: "deny" },
    { id: "x", label: "Something new", kind: "other" },
  ],
});
const pick = (optionId: string): RequestAnswer => ({ kind: "approval", optionId });

describe("a parent agent's answer ceiling", () => {
  it.each(ROWS)("parent %s, child %s, %s, %s → allowed %s", (p, c, action, d, ok) => {
    expect(parentMayAllow(p, c, action, d).ok).toBe(ok);
  });

  it("always lets a parent deny, and judges an option of unknown meaning as the broadest allow", () => {
    const r = request("command");
    expect(answerRefusal("readOnly", "readOnly", r, pick("n"))).toBeNull();
    expect(answerRefusal("readOnly", "readOnly", r, pick("y"))).toMatch(/read-only/);
    expect(answerRefusal("ask", "ask", r, pick("y"))).toBeNull();
    expect(answerRefusal("ask", "ask", r, pick("s"))).toMatch(/one request at a time/);
    expect(answerRefusal("ask", "ask", r, pick("x"))).toMatch(/one request at a time/);
    expect(answerRefusal("ask", "ask", r, pick("missing"))).toMatch(/one request at a time/);
  });
});
