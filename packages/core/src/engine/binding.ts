// Capturing a Binding (protocol.md §5.5, lifecycle.md §4.1): what the user picked, plus what the
// engine resolves at that moment (access level, auth fingerprint, billing, checkout identity).
// Queue revalidation (Q4) compares a captured binding with a fresh capture of the thread's.
import {
  type Binding,
  type BindingInput,
  type Checkout,
  MAIN_ACCOUNT,
  type Thread,
} from "@mythra/protocol";
import { EngineError, invalidState } from "./errors.ts";
import type { ProviderPort } from "./ports.ts";

export function resolveBinding(
  providers: ProviderPort,
  input: BindingInput,
  checkout: Checkout | null,
): Binding {
  const info = providers.info(input.provider);
  if (!info) {
    throw new EngineError("PROVIDER_UNAVAILABLE", `provider ${input.provider} is not available`, {
      details: { provider: input.provider },
    });
  }
  const mode = info.capabilities.permissionModes.find((m) => m.id === input.permissionMode);
  if (!mode) {
    // Unknown permission modes fail closed (AGENTS.md "Providers and quirks").
    throw new EngineError(
      "CAPABILITY_UNSUPPORTED",
      `provider ${input.provider} has no permission mode ${input.permissionMode}`,
    );
  }
  // Which sign-in (M3.38): the one asked for, else the provider's default for a new thread. An
  // account that's gone is refused rather than swapped for another: accounts never switch alone.
  let account = MAIN_ACCOUNT;
  let auth = info.auth;
  if (info.accounts) {
    account = input.account ?? providers.accounts?.defaultOf(input.provider) ?? MAIN_ACCOUNT;
    const found = info.accounts.find((a) => a.id === account);
    if (!found) {
      throw new EngineError(
        "PROVIDER_UNAVAILABLE",
        "This thread's account was removed. Choose another account for it.",
        { details: { provider: input.provider, account } },
      );
    }
    auth = found.auth;
  }
  return {
    provider: input.provider,
    model: input.model,
    effort: input.effort ?? null,
    permissionMode: input.permissionMode,
    accessLevel: mode.level,
    authFingerprint: auth.fingerprint,
    billing: auth.billing,
    checkoutId: checkout?.id ?? null,
    checkoutIdentity: checkout && isResolved(checkout) ? checkout.identity : null,
    isolated: info.isolated,
    ...(account === MAIN_ACCOUNT ? {} : { account }),
  };
}

/**
 * A binding with the user's change applied. The thread keeps its account; a change of provider
 * without one takes the new provider's default, never the old provider's account id.
 */
export function mergeBindingInput(b: Binding, change: Partial<BindingInput>): BindingInput {
  const input = { ...bindingInput(b), ...change };
  if (change.provider && change.provider !== b.provider && change.account === undefined) {
    delete input.account;
  }
  return input;
}

/**
 * A thread that has talked to its provider moves to another of its accounts only through
 * `thread.continueOnAccount`, which carries the conversation along (M3.38).
 */
export function refuseAccountMove(thread: Thread, input: BindingInput): void {
  if (!thread.providerSession || input.provider !== thread.binding.provider) return;
  const now = thread.binding.account ?? MAIN_ACCOUNT;
  if ((input.account ?? now) === now) return;
  throw invalidState("hasSession", "Move this conversation with Continue on another account.");
}

/**
 * The thread's binding captured again now, for a turn Mythra starts or queues itself (a sub-agent
 * message, a follow-up): the sign-in, the billing choice (decisions/0011) or the checkout may have
 * changed since the thread's last send. As stored when the provider can't be read now; the queue
 * revalidates that one before it runs (Q4).
 */
export function freshBinding(
  providers: ProviderPort,
  thread: { binding: Binding },
  checkout: Checkout | null,
): Binding {
  try {
    return resolveBinding(providers, bindingInput(thread.binding), checkout);
  } catch {
    return thread.binding;
  }
}

/** The user-chosen half of a binding, to re-resolve it later: on the same account, always. */
export function bindingInput(b: Binding): BindingInput {
  return {
    provider: b.provider,
    model: b.model,
    effort: b.effort,
    permissionMode: b.permissionMode,
    account: b.account ?? MAIN_ACCOUNT,
  };
}

/** A worktree checkout is unresolved until Git has created it (setup `pending`). */
export function isResolved(c: Checkout): boolean {
  return !c.identity.startsWith("pending:");
}
