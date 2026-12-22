// The programs providers run on (Claude Code, Codex) and their updates: Settings › Updates. Mythra
// never installs one; it runs the update of a program the user installed, the way they installed it.
import { z } from "zod";
import { Iso, ProviderId } from "../primitives.ts";

/** One update of a program, from the press of Update to its end. The last one per engine start. */
export const ProgramUpdateRun = z.object({
  state: z.enum(["running", "succeeded", "failed"]),
  startedAt: Iso,
  endedAt: Iso.nullable(),
  /** The version it started from, and the one installed now that it ended. */
  from: z.string(),
  to: z.string().nullable(),
  /** Why it failed, as a sentence to show. */
  problem: z.string().nullable(),
  /** The end of what the update printed (at most 16 KB), terminal codes removed. */
  log: z.string(),
});
export type ProgramUpdateRun = z.infer<typeof ProgramUpdateRun>;

export const ProgramUpdate = z.object({
  /** The provider the program belongs to; others may run on it too (OpenRouter runs on Codex). */
  provider: ProviderId,
  name: z.string(),
  /** Null: not found on this computer. */
  installed: z.string().nullable(),
  /** How it was installed, in words ("npm", "Its own installer"). */
  method: z.string().nullable(),
  path: z.string().nullable(),
  /** The newest version for that way of installing, once it's known, and when it was read. */
  latest: z.string().nullable(),
  latestAt: Iso.nullable(),
  /** `latest` is newer than `installed`. */
  newer: z.boolean(),
  /** Mythra can run the update itself. */
  runnable: z.boolean(),
  /** The command that updates it by hand, when there is one. */
  command: z.string().nullable(),
  /** Why Mythra can't run it, or what to know first (administrator rights). */
  note: z.string().nullable(),
  /**
   * What running agents mean for the update. `finish`: it installs beside the running version, so
   * they finish on that one. `block`: it replaces the program's files, so they must end first.
   */
  agents: z.enum(["finish", "block"]),
  /** Why the last check couldn't tell the newest version. */
  problem: z.string().nullable(),
  run: ProgramUpdateRun.nullable(),
});
export type ProgramUpdate = z.infer<typeof ProgramUpdate>;

export const ProgramUpdates = z.object({
  /** The engine is looking at the programs or asking for their newest versions. */
  checking: z.boolean(),
  programs: z.array(ProgramUpdate),
});
export type ProgramUpdates = z.infer<typeof ProgramUpdates>;
