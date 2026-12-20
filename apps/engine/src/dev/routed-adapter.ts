// The UI dev harness's provider slot: the scripted fake provider, but each new thread session plays
// the next script the seeder queued (so every seeded thread tells its own story), and hands back
// the `/mcp` server it was given, so the seeder can call agent tools as that session. Sessions
// without `/mcp` (generated titles, Run find) and anything opened once the queue is empty play the
// slot's default script.
import {
  createFakeAdapter,
  type FakeScript,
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
  readonly #queue: Queued[] = [];

  /** `brand` is the name and logo the slot reports, so the UI draws the real marks (rule 22). */
  constructor(
    base: FakeScript,
    models: ProviderModel[],
    brand: { displayName: string; logo: string },
  ) {
    const make = (script: FakeScript) =>
      createFakeAdapter({ script: { ...base, ...script }, models, closeGraceMs: 300 });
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
        if (!next) return fallback.open(o);
        next.opened(server);
        return make(next.script).open(o);
      },
      resume: (id, o) => fallback.resume(id, o),
    };
  }

  /** Queues the script the next thread session plays; resolves with its `/mcp` server once open. */
  next(script: FakeScript): Promise<McpServerConfig | null> {
    return new Promise((opened) => this.#queue.push({ script, opened }));
  }

  get pending(): number {
    return this.#queue.length;
  }
}
