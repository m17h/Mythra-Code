// Which provider session a thread's next turn uses on its account (M3.38, decisions/0013). A session
// resumes only on the sign-in that made it. The one exception is a thread the user moved to another
// account (`thread.continueOnAccount`): its conversation is carried over once, by the provider's
// own transcript where it can be, else from the briefing.
import { MAIN_ACCOUNT, type Thread } from "@mythra/protocol";
import type { ThreadStep } from "./view.ts";

export interface SessionPlan {
  resume?: string;
  carry?: { from: string; briefing: string };
}

export function sessionPlan(thread: Thread, account: string | undefined): SessionPlan {
  const s = thread.providerSession;
  if (!s) return {};
  const to = account ?? MAIN_ACCOUNT;
  const from = s.account ?? MAIN_ACCOUNT;
  if (from === to) return { resume: s.sessionId };
  const c = thread.carry;
  if (c && c.from === from && c.to === to) {
    return { resume: s.sessionId, carry: { from, briefing: c.briefing } };
  }
  // Never resumed on another sign-in by itself: a new session starts there.
  return {};
}

/**
 * The thread's session is now the one on `account`; a carry is done once a turn started there. A
 * transcript that wouldn't resume is said in the conversation, since the agent got the briefing.
 */
export function sessionStarted(
  s: ThreadStep,
  sessionId: string,
  generation: number,
  account: string | undefined,
  carried: "transcript" | "briefing" | undefined,
): void {
  const { carry, ...thread } = s.thread;
  s.view.thread = {
    ...thread,
    providerSession: {
      sessionId,
      runtimeGeneration: generation,
      ...(account && account !== MAIN_ACCOUNT ? { account } : {}),
    },
  };
  if (carry?.via === "transcript" && carried === "briefing") {
    s.addItem({
      type: "notice",
      turnId: s.view.activeTurn?.id ?? null,
      notice: "accountSwitch",
      text: "The conversation couldn't be resumed on this account, so the agent started from a briefing of it.",
    });
  }
}
