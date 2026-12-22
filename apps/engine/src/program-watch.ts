// Notices when a provider's program was replaced on disk (Claude Code or Codex updated itself, or the
// user updated it), so the engine looks at that provider again: its version, and the models only the
// new one lists. It reads the file's identity and starts no process.
// quirk: CLAUDE-081, CODEX-029
import { statSync } from "node:fs";
import type { ProviderId } from "@mythra/protocol";

const EVERY_MS = 30_000;

/** Volume, file index, size and time: installers retarget links and replace files in place. */
function identityOf(path: string): string | null {
  try {
    const s = statSync(path, { bigint: true });
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch {
    // Gone, or mid-replacement: nothing to detect yet.
    return null;
  }
}

export interface ProgramWatchOptions {
  providers: readonly ProviderId[];
  /** Where the last detection found the provider's program. */
  pathOf: (provider: ProviderId) => string | undefined;
  refresh: (provider: ProviderId) => Promise<void>;
  onError: (provider: ProviderId, err: unknown) => void;
}

export class ProgramWatch {
  readonly #o: ProgramWatchOptions;
  readonly #seen = new Map<ProviderId, { path: string; identity: string; changed?: string }>();
  #timer: NodeJS.Timeout | undefined;
  #running = false;

  constructor(o: ProgramWatchOptions) {
    this.#o = o;
  }

  start(): void {
    this.#timer = setInterval(() => void this.check(), EVERY_MS);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  /** One look at every program. A change counts once two looks agree, so a half-written file doesn't. */
  async check(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      for (const id of this.#o.providers) {
        const path = this.#o.pathOf(id);
        const identity = path ? identityOf(path) : null;
        if (!path || !identity) continue;
        const seen = this.#seen.get(id);
        if (!seen || seen.path !== path || seen.identity === identity) {
          this.#seen.set(id, { path, identity });
        } else if (seen.changed !== identity) {
          seen.changed = identity;
        } else {
          this.#seen.set(id, { path, identity });
          await this.#o.refresh(id).catch((err) => this.#o.onError(id, err));
        }
      }
    } finally {
      this.#running = false;
    }
  }
}
