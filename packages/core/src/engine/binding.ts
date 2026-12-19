// Capturing a Binding (protocol.md §5.5, lifecycle.md §4.1): what the user picked, plus what the
// engine resolves at that moment (access level, auth fingerprint, billing, checkout identity).
// Queue revalidation (Q4) compares a captured binding with a fresh capture of the thread's.
import type { Binding, BindingInput, Checkout } from "@mythra/protocol";
import { EngineError } from "./errors.ts";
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
  return {
    provider: input.provider,
    model: input.model,
    effort: input.effort ?? null,
    permissionMode: input.permissionMode,
    accessLevel: mode.level,
    authFingerprint: info.auth.fingerprint,
    billing: info.auth.billing,
    checkoutId: checkout?.id ?? null,
    checkoutIdentity: checkout && isResolved(checkout) ? checkout.identity : null,
    isolated: info.isolated,
  };
}

/** The user-chosen half of a binding, to re-resolve it later. */
export function bindingInput(b: Binding): BindingInput {
  return {
    provider: b.provider,
    model: b.model,
    effort: b.effort,
    permissionMode: b.permissionMode,
  };
}

/** A worktree checkout is unresolved until Git has created it (setup `pending`). */
export function isResolved(c: Checkout): boolean {
  return !c.identity.startsWith("pending:");
}
