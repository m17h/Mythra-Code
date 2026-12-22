// Keeps open findings on their attempt's newest Receipt (lifecycle.md §9.5). It hears every commit;
// after a run it asks Git where the lines went, then writes that on the global lane, unless a newer
// Receipt or the user's own command got there first. A resolved finding stays where it was.
import type { EngineCore } from "../engine/core.ts";
import { Halted } from "../engine/support.ts";
import { Tx } from "../engine/tx.ts";
import { placeOnNewest } from "./place.ts";
import { OPEN_FINDINGS, type OpenFinding, toOpen, updateFinding } from "./records.ts";

const BEHIND = `${OPEN_FINDINGS} AND f.receipt_id != r.id`;

export class FindingFollower {
  readonly #core: EngineCore;
  #look = false;
  #running: Promise<void> | null = null;
  #closed = false;

  constructor(core: EngineCore) {
    this.#core = core;
    core.committed.add((tx) => {
      if (tx.changes.some((c) => c.op === "upsert" && NEWS.has(c.ref.type))) this.start();
    });
  }

  /** Looks for findings left behind: after each such commit, and once after recovery. */
  start(): void {
    this.#look = true;
    this.#wake();
  }

  /** Resolves when everything heard of so far is followed. */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#running;
  }

  #wake(): void {
    if (!this.#look || this.#running || this.#closed) return;
    this.#look = false;
    this.#running = this.#follow()
      .catch((err) => {
        if (!(err instanceof Halted)) this.#core.log("findings weren't followed", err);
      })
      .finally(() => {
        this.#running = null;
        this.#wake();
      });
  }

  async #follow(): Promise<void> {
    const behind = await this.#behind();
    if (behind.length === 0) return;
    const placed = await placeOnNewest(this.#core, behind);
    await this.#core.global.run(async () => {
      const tx = new Tx();
      const still = new Map((await this.#behind()).map((o) => [o.finding.id, o.receipt.id]));
      for (const f of placed) if (still.get(f.id) === f.receiptId) updateFinding(tx, f);
      await this.#core.commit(tx);
    });
  }

  async #behind(): Promise<OpenFinding[]> {
    return (await this.#core.store.all(BEHIND)).map(toOpen);
  }
}

/** A new Receipt moves the place findings are held against; a new or reopened one may be behind. */
const NEWS: ReadonlySet<string> = new Set(["receipt", "finding"]);
