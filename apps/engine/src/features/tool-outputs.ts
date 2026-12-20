// Agent command output (protocol.md §5.8, source `tool`): what a provider streams for a tool call,
// as `tool.updated` output, kept by the same rules as Run output: the last 256 KiB in memory (the
// `output` topic's tail) and every byte in a spill file under `outputs/<id>/`, which `output.read`
// serves after the tool ended or the engine restarted. Core creates one on a tool's first output.
import path from "node:path";
import { OutputBuffer } from "@mythra/exec";
import type { ItemId, OutputId } from "@mythra/protocol";
import type { Attached } from "./base.ts";
import { type Outputs, TAIL_BYTES } from "./outputs.ts";

export class ToolOutputs {
  readonly #a: Attached;
  readonly #outputs: Outputs;
  readonly #live = new Map<string, OutputBuffer>();
  readonly #ending = new Set<Promise<void>>();

  constructor(a: Attached, outputs: Outputs) {
    this.#a = a;
    this.#outputs = outputs;
  }

  /** Outputs left open by an engine that stopped: nothing will write to them again. */
  async recover(): Promise<void> {
    await this.#a.write((tx) => {
      tx.write({ sql: "UPDATE outputs SET ended = 1 WHERE source_kind = 'tool' AND ended = 0" });
    });
  }

  async start(req: { itemId: ItemId }): Promise<OutputId> {
    const outputId = this.#a.host.ports.ids.next("OutputId");
    await this.#a.write((tx, at) =>
      this.#outputs.create(tx, {
        id: outputId,
        kind: "tool",
        sourceId: req.itemId,
        at,
        spill: true,
      }),
    );
    const spillPath = path.join(this.#outputs.spillDir(outputId), "tool.log");
    const buf = new OutputBuffer({ capacityBytes: TAIL_BYTES, spillPath });
    this.#live.set(outputId, buf);
    this.#outputs.attachReader(outputId, {
      tail: (max) => ({ text: buf.text(max), size: buf.size, retainedFrom: buf.retainedFrom }),
    });
    return outputId;
  }

  append(outputId: string, data: string): void {
    const buf = this.#live.get(outputId);
    if (!buf || data === "") return;
    this.#outputs.append(outputId, buf.append(data), data);
  }

  /** The tool ended: flush the spill file, then mark the output ended for its subscribers. */
  end(outputId: string): void {
    const buf = this.#live.get(outputId);
    if (!buf) return;
    this.#live.delete(outputId);
    const done = (async () => {
      await buf.end();
      if (this.#a.closed) return;
      await this.#a.write((tx) => this.#outputs.end(tx, outputId));
      this.#outputs.forget(outputId);
    })()
      .catch((err) => this.#a.log(`tool output ${outputId}`, err))
      .finally(() => this.#ending.delete(done));
    this.#ending.add(done);
  }

  /** Engine stop: end every open output while writes are still allowed. */
  async close(): Promise<void> {
    for (const id of [...this.#live.keys()]) this.end(id);
    await Promise.all([...this.#ending]);
  }
}
