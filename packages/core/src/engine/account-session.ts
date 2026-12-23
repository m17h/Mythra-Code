// Which provider session a thread's next turn uses. A session resumes only on the provider and the
// sign-in that made it (M3.38, decisions/0013). The one exception is a thread the user moved to
// another account (`thread.continueOnAccount`): its conversation is carried over once, by the
// provider's own transcript where it can be, else from the briefing. An agent that starts without
// the conversation so far is always said to in the thread.
import { type Binding, conversationProvider, MAIN_ACCOUNT, type Thread } from "@mythra/protocol";
import type { OpenedSession, ProviderPort } from "./ports.ts";
import type { ThreadStep } from "./view.ts";

export interface SessionPlan {
  resume?: string;
  carry?: { from: string; briefing: string };
  /** What the session started from: its instructions hold it, so every resume passes it again. */
  briefing?: string;
}

export function sessionPlan(
  thread: Thread,
  binding: Pick<Binding, "provider" | "account">,
): SessionPlan {
  const s = thread.providerSession;
  // Another provider's session is never offered for resume: it means nothing there.
  if (!s || conversationProvider(thread) !== binding.provider) return {};
  const to = binding.account ?? MAIN_ACCOUNT;
  const from = s.account ?? MAIN_ACCOUNT;
  const told = s.briefing ? { briefing: s.briefing } : {};
  if (from === to) return { resume: s.sessionId, ...told };
  const c = thread.carry;
  if (c && c.from === from && c.to === to) {
    return { resume: s.sessionId, carry: { from, briefing: c.briefing }, ...told };
  }
  // Never resumed on another sign-in by itself: a new session starts there.
  return {};
}

/**
 * A turn starts on this session, so it's the thread's now; a carry is done once a turn started
 * there. An agent that didn't get the conversation, or got a briefing instead of its transcript, is
 * said in the thread, once: the turns after it run on the same generation.
 */
export function sessionStarted(
  s: ThreadStep,
  providers: Pick<ProviderPort, "info">,
  binding: Pick<Binding, "provider" | "account">,
  generation: number,
  { session, carried, resumed }: OpenedSession,
): void {
  const { carry, ...thread } = s.thread;
  const before = thread.providerSession;
  const from = conversationProvider(thread);
  const { provider, account } = binding;
  const kept = resumed || carried === "transcript" ? before?.briefing : undefined;
  const briefing = carried === "briefing" ? carry?.briefing : kept;
  s.view.thread = {
    ...thread,
    // `idleClosedAt` goes with this: the session has a process again.
    providerSession: {
      sessionId: session.init.sessionId,
      runtimeGeneration: generation,
      provider,
      ...(account && account !== MAIN_ACCOUNT ? { account } : {}),
      ...(briefing ? { briefing } : {}),
    },
  };
  const say = (notice: "accountSwitch" | "freshStart", text: string) =>
    s.addItem({ type: "notice", turnId: s.view.activeTurn?.id ?? null, notice, text });
  if (carry?.via === "transcript" && carried === "briefing") {
    say(
      "accountSwitch",
      "The conversation couldn't be resumed on this account, so the agent started from a briefing of it.",
    );
  }
  if (before && before.runtimeGeneration !== generation && !resumed && !carried) {
    const name = (id: Binding["provider"]) => providers.info(id)?.displayName ?? id;
    say(
      "freshStart",
      from && from !== provider
        ? `${name(provider)} started fresh with this message. It can't see the earlier conversation with ${name(from)}.`
        : `${name(provider)} couldn't reopen this conversation, so it started fresh with this message. It can't see anything before it.`,
    );
  }
}
