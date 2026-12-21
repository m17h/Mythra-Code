// The user's billing choice per provider (decisions/0011, M3.32): kept in settings, handed to the
// provider port for detection and for sessions opened without a binding, and re-detected when it
// changes, so the next binding captures it. A running turn keeps the billing it started with: its
// session is never touched here, and the runner opens a new one for a turn bound to the other.
import { type BillingChoice, ProviderId, type Settings, type ThreadId } from "@mythra/protocol";
import type { EngineCore } from "./core.ts";
import { Tx } from "./tx.ts";

type Choices = Partial<Record<ProviderId, BillingChoice>>;

export function billingChoices(s: Pick<Settings, "providers">): Choices {
  const out: Choices = {};
  for (const id of ProviderId.options) {
    const choice = s.providers[id]?.billing;
    if (choice) out[id] = choice;
  }
  return out;
}

/**
 * Hands the stored choices to the provider port, then re-detects every provider whose last
 * detection reported another choice, and publishes the result. Detection never starts a session
 * or touches a running one.
 */
export async function applyBillingChoices(
  core: EngineCore,
  settings: Pick<Settings, "providers">,
): Promise<void> {
  const providers = core.ports.providers;
  const choices = billingChoices(settings);
  providers.setBilling?.(choices);
  const stale = ProviderId.options.filter((id) => {
    const offered = providers.info(id)?.billingOptions;
    return offered !== undefined && offered.selected !== (choices[id] ?? "subscription");
  });
  if (!stale.length || !providers.refresh) return;
  for (const id of stale) await providers.refresh(id);
  await publishProviders(core);
}

/**
 * The `providers` topic hears the last detection, queued turns retry T2, and the usage feature
 * learns who bills what now (plan limits, M3.37).
 */
export async function publishProviders(core: EngineCore): Promise<void> {
  const tx = new Tx();
  for (const id of ProviderId.options) {
    const value = core.ports.providers.info(id);
    if (value) tx.change({ op: "upsert", ref: { type: "provider", id }, value }, ["providers"]);
  }
  await core.commit(tx);
  core.ports.features.usage.providersChanged?.();
  const rows = await core.store.all<{ id: ThreadId }>(
    "SELECT thread_id AS id FROM turns WHERE status = 'queued'",
  );
  for (const { id } of rows) core.actor(id).kick();
}
