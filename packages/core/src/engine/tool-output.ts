// A provider tool's streamed output (an agent's command stdout and stderr) as a `tool` output
// (protocol.md §5.8) linked from its timeline item by `outputId`. The output is created on the
// tool's first output, so a tool that never prints shows nothing to expand. Each one ends with its
// tool, or with the turn's stream, whichever comes first.
import type { ItemId, OutputId } from "@mythra/protocol";
import type { HostPort } from "./ports.ts";
import type { ThreadStep } from "./view.ts";

interface Host {
  readonly io: { readonly ports: { readonly features: { readonly host: HostPort } } };
  step(fn: (s: ThreadStep) => unknown): Promise<unknown>;
}

/** One turn's tool outputs, keyed by the provider's own tool id. */
export class ToolOutputs {
  readonly #open = new Map<string, Promise<OutputId | null>>();
  /** Tools whose output ended; a late chunk never starts a second output for them. */
  readonly #ended = new Set<string>();
  #port: HostPort | null = null;

  /** Appends `data` to the tool's output, creating it (and linking the item) the first time. */
  async append(host: Host, nativeId: string, itemId: ItemId, data: string): Promise<void> {
    const port = host.io.ports.features.host;
    if (!port.startToolOutput || !port.appendToolOutput || this.#ended.has(nativeId)) return;
    this.#port = port;
    let pending = this.#open.get(nativeId);
    const first = pending === undefined;
    if (!pending) {
      pending = this.#create(port, itemId);
      this.#open.set(nativeId, pending);
    }
    const outputId = await pending;
    if (outputId === null) return;
    port.appendToolOutput(outputId, data);
    if (!first) return;
    await host.step((s) => {
      const item = s.known.get(itemId);
      if (item?.type === "tool" && item.outputId === undefined) s.updateItem({ ...item, outputId });
    });
  }

  /** The tool finished: its output ends (nothing more is appended). */
  end(nativeId: string): void {
    this.#ended.add(nativeId);
    const pending = this.#open.get(nativeId);
    if (!pending) return;
    this.#open.delete(nativeId);
    const port = this.#port;
    void pending.then((id) => {
      if (id !== null) port?.endToolOutput?.(id);
    });
  }

  /** The turn's stream closed: every output still open ends with it. */
  endAll(): void {
    for (const nativeId of [...this.#open.keys()]) this.end(nativeId);
  }

  async #create(port: HostPort, itemId: ItemId): Promise<OutputId | null> {
    if (!port.startToolOutput) return null;
    // A failed create loses only the output view; the tool row and the turn go on.
    return port.startToolOutput({ itemId }).catch(() => null);
  }
}
