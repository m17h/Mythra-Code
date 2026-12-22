// Commands and queries: updating the programs providers run on (Settings › Updates).
import { z } from "zod";
import { Count, Empty, ProviderId } from "../primitives.ts";
import { command, none, query } from "./define.ts";

export const programUpdateCommands = {
  /**
   * Looks at the installed programs and asks for their newest versions now. Opening the `updates`
   * topic does the same, but asks for versions at most once an hour. Changes nothing installed.
   */
  "updates.check": command("host", none, Empty, Empty),
  /**
   * Runs the program's own update as a process of the engine's, with a time limit; how it goes
   * arrives on the `updates` topic. INVALID_STATE with `details.state`: `nothingToUpdate`,
   * `updating`, or `agentsRunning` when agents work on it and `whileRunning` isn't set. One that
   * replaces the program's files (`agents: "block"`) is refused then whatever `whileRunning` says.
   */
  "updates.run": command(
    "host",
    none,
    z.object({ provider: ProviderId, whileRunning: z.boolean().optional() }),
    Empty,
  ),
} as const;

export const programUpdateQueries = {
  /** How many agents work on the provider's program right now, over every provider that runs on it. */
  "updates.agents": query(z.object({ provider: ProviderId }), z.object({ running: Count })),
} as const;
