// The Access picker once promised "own worktree only" for Full access and "asks before commands" for
// a mode that runs commands in a sandbox without asking. What it says now comes from each mode's
// `enforcement`, and a mode that doesn't report one gets no claim at all.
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

it("claims nothing for modes that don't report it, or that don't agree", () => {
  const bare = sandboxed.map(({ enforcement: _, ...m }) => m);
  expect(subs(bare)).toEqual([undefined, undefined, undefined, undefined]);
  expect(enforcementNote(bare)).toBeUndefined();

  const mixed = [checked[0], sandboxed[1], sandboxed[2]].filter((m) => m !== undefined);
  expect(enforcementNote(mixed)).toBeUndefined();
  expect(enforcementNote(undefined)).toBeUndefined();
});
