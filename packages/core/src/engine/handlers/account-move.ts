// thread.continueOnAccount (M3.38, decisions/0013): the user moves an idle thread to another of its
// provider's sign-ins, usually from the offer under a turn a plan limit stopped. It never happens
// on its own. The conversation goes along (`Thread.carry`): Claude Code's own transcript is copied
// to the other account and resumed; a provider that can't carry a session between sign-ins starts
// there from Hand off's briefing (M3.7). Either way the prompt cache starts over.
import {
  type AccountCarry,
  conversationProvider,
  MAIN_ACCOUNT,
  type ProviderAccount,
  type Thread,
  type Turn,
  type TurnId,
} from "@mythra/protocol";
import { messageText } from "@mythra/provider-kit";
import { clip, renderBriefing } from "../../handoff/briefing.ts";
import { gatherFacts } from "../../handoff/facts.ts";
import { bindingInput, resolveBinding } from "../binding.ts";
import { checkRev, EngineError, invalidState } from "../errors.ts";
import { enqueueInStep } from "../queue.ts";
import { loadDoc } from "../rows.ts";
import { createTurnInStep } from "../turn-create.ts";
import { type Handled, type HandlerCtx, onThread } from "./context.ts";

const MAX_STOPPED = 6_000;

interface Args {
  threadId: string;
  accountId: string;
  continue: boolean;
}

export async function continueOnAccount(ctx: HandlerCtx, a: Args): Promise<Handled> {
  const core = ctx.core;
  // Read before the step, as a hand-off preview is: the briefing reads the store and Git.
  const before = await loadDoc<Thread>(core.store, "threads", a.threadId);
  const facts = before?.providerSession ? await gatherFacts(core, a.threadId) : null;
  const lastId = facts?.view.latestTurn?.id;
  const last = lastId ? await loadDoc<Turn>(core.store, "turns", lastId) : null;
  return onThread(ctx, a.threadId, (s, actor) => {
    checkRev(s.thread.rev, ctx.expectRev);
    const t = s.thread;
    if (t.lineage.kind === "child") {
      throw invalidState("child", "A sub-agent runs on its parent's account.");
    }
    if (t.state !== "open") throw invalidState(t.state, "the thread isn't open");
    if (s.view.activeTurn) {
      throw new EngineError("THREAD_BUSY", "Stop the running turn before moving the thread.");
    }
    const provider = t.binding.provider;
    const info = core.ports.providers.info(provider);
    const target = info?.accounts?.find((x) => x.id === a.accountId);
    if (!info || !target) {
      throw new EngineError("INVALID_PARAMS", "That isn't one of this provider's accounts.");
    }
    const from = t.binding.account ?? MAIN_ACCOUNT;
    refuseTarget(core.ports.features.usage.accountAtLimit, provider, target, from);
    const name = info.displayName ?? provider;
    const fromName = info.accounts?.find((x) => x.id === from)?.name ?? from;
    const stopped =
      last && last.status === "failed" && last.error?.kind === "usageLimit" ? last : null;
    // The conversation goes along, from the account its session ran on. Another provider's stays
    // behind: this one never had it.
    const session = conversationProvider(t) === provider ? t.providerSession : undefined;
    const sessionAccount = session?.account ?? MAIN_ACCOUNT;
    let carry: AccountCarry | undefined;
    if (session && facts && sessionAccount !== target.id) {
      const transcript = core.ports.providers.accounts?.canCarry(provider) ?? false;
      carry = {
        from: sessionAccount,
        to: target.id,
        via: transcript ? "transcript" : "briefing",
        briefing: briefingFor(name, renderBriefing(facts).text, stopped),
      };
    }
    const binding = resolveBinding(
      core.ports.providers,
      { ...bindingInput(t.binding), account: target.id },
      s.view.checkout,
    );
    const { carry: _was, ...rest } = t;
    s.view.thread = { ...rest, binding, ...(carry ? { carry } : {}) };
    s.addItem({
      type: "notice",
      turnId: null,
      notice: "accountSwitch",
      text: noticeText(name, target.name, carry?.via),
    });
    if (!a.continue) {
      s.tx.result = { turnId: null };
      return;
    }
    const why = stopped ? `: the last turn stopped at ${fromName}'s usage limit` : "";
    const input = { text: `Continue where you left off${why}.` };
    if (s.view.thread.hold || s.view.queue.length > 0) {
      enqueueInStep(s, input, binding);
      s.tx.result = { turnId: null };
      return;
    }
    const turn = createTurnInStep(s, actor, { input, origin: "user", binding });
    s.tx.result = { turnId: turn.id as TurnId };
  });
}

/** Only a signed-in account that has room: never one at its own limit, never a key. */
function refuseTarget(
  atLimit: ((provider: Thread["binding"]["provider"], account: string) => boolean) | undefined,
  provider: Thread["binding"]["provider"],
  target: ProviderAccount,
  from: string,
): void {
  if (target.id === from) throw invalidState("sameAccount", "The thread is already on it.");
  if (target.status !== "ready") {
    throw invalidState(target.status, `${target.name} isn't signed in.`);
  }
  if (target.auth.billing !== "subscription") {
    throw invalidState(
      target.auth.billing,
      "An API key pays for every account now, so moving the thread changes nothing.",
    );
  }
  if (atLimit?.(provider, target.id)) {
    throw invalidState("atLimit", `${target.name} is at its plan limit too.`);
  }
}

function briefingFor(provider: string, briefing: string, stopped: Turn | null): string {
  const head =
    `This thread moved to this ${provider} sign-in from another one, which can't hand its ` +
    "conversation over, so this session starts from Mythra's briefing of it.\n\n";
  const tail = stopped
    ? "\n## Where it stopped\n\nThe last turn stopped at the other sign-in's usage limit " +
      `before it finished. Its request was:\n\n${clip(messageText(stopped.input), MAX_STOPPED)}\n`
    : "";
  return `${head}${briefing}${tail}`;
}

function noticeText(provider: string, to: string, via: AccountCarry["via"] | undefined): string {
  if (via === "transcript") {
    return (
      `Moved to ${to}. ${provider}'s conversation was copied to ${to} and resumes there. ` +
      "The prompt cache starts over, so the next turn reads the whole conversation again."
    );
  }
  if (via === "briefing") {
    return (
      `Moved to ${to}. ${provider} can't carry a conversation between sign-ins, so the agent on ` +
      `${to} starts from a briefing of this thread. The prompt cache starts over.`
    );
  }
  return `Moved to ${to}.`;
}
