// A message that waits for the user to say what becomes of it: a restart caught it before it was
// sent, or its delivery was never confirmed (lifecycle.md §4.2, §10.4). The words and the choices,
// from what the engine reports, for the thread's card and its Inbox row. Nothing is sent without one
// of these presses.
import type { EntityOf } from "@mythra/client";

type Thread = EntityOf<"thread">;
type Turn = EntityOf<"turn">;

/** Only `send` and `again` send the message; `goOn` lets what's queued go. */
export type HeldChoice = "send" | "again" | "arrived" | "drop" | "goOn";

export interface Held {
  title: string;
  why: string;
  /** What the message says, for where it isn't on screen. Empty when no message waits. */
  message: string;
  choices: readonly { id: HeldChoice; label: string }[];
}

const DROP = { id: "drop", label: "Don't send" } as const;

/** The user's own message, a parent agent's brief, or Mythra handing over sub-agents' results. */
function what(turn: Turn): string {
  if (turn.origin === "delegated") return "its task";
  return turn.origin === "childWake" ? "its sub-agents' results" : "this message";
}

/** `turn`: the thread's active turn. Null when nothing waits for the user this way. */
export function heldOf(thread: Thread, turn: Turn | undefined): Held | null {
  const message = turn?.input.text ?? "";
  if (turn?.status === "unresolved") {
    return {
      title: `Mythra can't tell whether the agent got ${what(turn)}`,
      why: "The agent never confirmed it, and Mythra hasn't sent it again. If it did arrive, sending it again repeats the work.",
      message,
      // None of them is the obvious one, so none is the key button and no shortcut presses it.
      choices: [
        { id: "again", label: "Send it again" },
        { id: "arrived", label: "It arrived, carry on" },
        DROP,
      ],
    };
  }
  if (thread.hold?.reason !== "engineRestart") return null;
  if (turn?.status === "queued") {
    return {
      title: `Mythra restarted before the agent got ${what(turn)}`,
      why: "It wasn't sent, and nothing goes out until you choose.",
      message,
      choices: [{ id: "send", label: "Send it now" }, DROP],
    };
  }
  // Before 2.0.0 was done, dropping the message kept the hold: a thread can still be left like that.
  if (thread.activeTurnId !== null) return null;
  return {
    title: "This thread has been on hold since Mythra restarted",
    why: "Nothing goes out until you let it go on. A message that's queued here is sent then.",
    message,
    choices: [{ id: "goOn", label: "Carry on" }],
  };
}
