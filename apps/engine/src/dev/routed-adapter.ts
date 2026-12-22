// The UI dev harness's provider slot: the scripted fake provider, but each new thread session plays
// the next script the seeder queued (so every seeded thread tells its own story), and hands back
// the `/mcp` server it was given, so the seeder can call agent tools as that session. Sessions
// without `/mcp` (generated titles, Run find) and anything opened once the queue is empty play the
// slot's default script. A session bills what the engine opened it for (the Settings choice), as a
// real provider's does.
import type { BillingChoice } from "@mythra/protocol";
import {
  createFakeAdapter,
  type FakeScript,
  type FakeTurn,
  type McpServerConfig,
  type ProviderAdapter,
  type ProviderModel,
} from "@mythra/provider-kit";

interface Queued {
  script: FakeScript;
  opened: (server: McpServerConfig | null) => void;
}

export class RoutedSlot {
  readonly adapter: ProviderAdapter;
  /** What the second opinions asked of this slot play (M4.7): one each, the last from then on. */
  readonly reviews: FakeTurn[] = [];
  readonly #queue: Queued[] = [];

  /** `brand` is the name and logo the slot reports, so the UI draws the real marks (rule 22). */
  constructor(
    base: FakeScript,
    models: ProviderModel[],
    brand: { displayName: string; logo: string },
  ) {
    const make = (script: Partial<FakeScript>, billing?: BillingChoice) =>
      createFakeAdapter({
        script: billed({ ...base, ...script }, billing),
        models,
        closeGraceMs: 300,
      });
    const fallback = make(base);
    this.adapter = {
      ...fallback,
      ...brand,
      detect: (ctx) => fallback.detect(ctx),
      models: (ctx) => fallback.models(ctx),
      capabilities: (m, a) => fallback.capabilities(m, a),
      open: (o) => {
        const server = o.mcpServers?.[0] ?? null;
        const next = server ? this.#queue.shift() : undefined;
        next?.opened(server);
        const script = o.readsOnly ? this.#review() : (next?.script ?? {});
        return make(script, o.billing).open(o);
      },
      resume: (id, o) => make({}, o.billing).resume(id, o),
    };
  }

  /** Queues the script the next thread session plays; resolves with its `/mcp` server once open. */
  next(script: FakeScript): Promise<McpServerConfig | null> {
    return new Promise((opened) => this.#queue.push({ script, opened }));
  }

  get pending(): number {
    return this.#queue.length;
  }

  #review(): Partial<FakeScript> {
    const turn = this.reviews.length > 1 ? this.reviews.shift() : this.reviews[0];
    return turn ? { turns: [turn] } : {};
  }
}

/** The script with the billing the session was opened for, when that's another one. */
function billed(script: FakeScript, billing: BillingChoice | undefined): FakeScript {
  if (!billing || (script.session?.billing ?? "subscription") === billing) return script;
  const authLabel = billing === "apiKey" ? "API key" : "Subscription";
  return { ...script, session: { ...script.session, billing, authLabel } };
}
