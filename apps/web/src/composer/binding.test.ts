// The Access picker once promised "own worktree only" for Full access and "asks before commands" for
// a mode that runs commands in a sandbox without asking. What it says now comes from each mode's
// `enforcement`, and a mode that doesn't report one gets no claim at all. When the levels differ
// (Codex's Ask first has no sandbox, its Read only and Edit files do: decisions/0009), the foot says
// which is which instead of nothing.
import type { PermissionMode } from "@mythra/protocol";
import { expect, it } from "vitest";
import { accessChoices, accessSub, enforcementNote } from "./binding.ts";

const sandboxed: PermissionMode[] = [
  { id: "read-only", label: "Read only", level: "readOnly", enforcement: "osSandbox" },
  { id: "ask", label: "Ask", level: "ask", enforcement: "osSandbox" },
  { id: "auto", label: "Auto", level: "autoEdit", enforcement: "osSandbox" },
  { id: "full", label: "Full", level: "full", enforcement: "none" },
];
const checked: PermissionMode[] = [
  { id: "readOnly", label: "Read-only", level: "readOnly", enforcement: "approvalOnly" },
  { id: "default", label: "Ask", level: "ask", enforcement: "approvalOnly" },
  { id: "acceptEdits", label: "Auto-edit", level: "autoEdit", enforcement: "approvalOnly" },
  { id: "bypass", label: "Full access", level: "full", enforcement: "none" },
];
const mixed: PermissionMode[] = [
  { id: "read-only", label: "Read only", level: "readOnly", enforcement: "osSandbox" },
  { id: "ask", label: "Ask", level: "ask", enforcement: "approvalOnly" },
  { id: "auto", label: "Auto", level: "autoEdit", enforcement: "osSandbox" },
  { id: "full", label: "Full", level: "full", enforcement: "none" },
];
const subs = (modes: PermissionMode[]) => accessChoices(modes).map((c) => accessSub(c.mode));

it("says what holds each mode, from the modes' enforcement and never a provider name", () => {
  expect(subs(sandboxed)).toEqual([undefined, undefined, "commands sandboxed", "never asks"]);
  expect(enforcementNote(sandboxed)).toMatch(/^Commands run in a sandbox: .*write only in this/);
  expect(enforcementNote(sandboxed)).toMatch(/Full access has no sandbox\.$/);

  expect(subs(checked)).toEqual([undefined, undefined, "asks before commands", "never asks"]);
  expect(enforcementNote(checked)).toBe(
    "There's no sandbox: a command you allow runs with your account's full access.",
  );
});

it("says which levels have a sandbox when they differ", () => {
  expect(subs(mixed)).toEqual([undefined, undefined, "commands sandboxed", "never asks"]);
  expect(enforcementNote(mixed)).toBe(
    "Ask first has no sandbox: what you allow can act anywhere your account can. Read only and " +
      "Edit files run commands in a sandbox: they can read most of your disk but write only in " +
      "this checkout, its Git data and your temp folder. Full access has no sandbox.",
  );
});

it("claims nothing for modes that don't report it, or that report no limit below Full access", () => {
  const bare = sandboxed.map(({ enforcement: _, ...m }) => m);
  expect(subs(bare)).toEqual([undefined, undefined, undefined, undefined]);
  expect(enforcementNote(bare)).toBeUndefined();

  const partly = mixed.map((m) => (m.level === "autoEdit" ? bare[2] : m));
  expect(enforcementNote(partly.filter((m) => m !== undefined))).toBeUndefined();
  const unheld = mixed.map(
    (m): PermissionMode => (m.level === "ask" ? { ...m, enforcement: "none" } : m),
  );
  expect(enforcementNote(unheld)).toBeUndefined();
  expect(enforcementNote(undefined)).toBeUndefined();
});
