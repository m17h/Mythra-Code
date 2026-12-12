interface RunningSave {
  revision: number;
  promise: Promise<void>;
}

interface PendingSave {
  revision: number;
  firstChangedAt: number;
  /** Latest change while coalescing; the save is due 900 ms after it. */
  lastChangedAt?: number;
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
  /** The armed timer is the coalescing timer (not a fixed retry delay). */
  coalescing?: boolean;
  running?: RunningSave;
}

const COALESCE_DELAY_MS = 900;
const CONTINUOUS_SAVE_LIMIT_MS = 5_000;
const MAX_SAVE_ATTEMPTS = 3;
const MAX_RETRY_DELAY_MS = 5_000;

/** Coalesce bursts while still persisting continuous output at least every
 * five seconds. Disk failures use a bounded retry budget; the dirty
 * entry remains available for an explicit flush after that budget is spent. */
export function createTranscriptSaveScheduler(options: {
  save: (threadId: string, isCurrent: () => boolean) => Promise<boolean>;
  dirty: (threadId: string, dirty: boolean) => void;
  onError: (error: unknown) => void;
}) {
  const pending = new Map<string, PendingSave>();

  const automaticRetryDelay = (failures: number) => Math.min(
    MAX_RETRY_DELAY_MS,
    COALESCE_DELAY_MS * (2 ** failures),
  );

  const coalesceDue = (entry: PendingSave) => Math.min(
    (entry.lastChangedAt ?? Date.now()) + COALESCE_DELAY_MS,
    entry.firstChangedAt + CONTINUOUS_SAVE_LIMIT_MS,
  );

  const arm = (id: string, entry: PendingSave, delay?: number) => {
    if (delay === undefined) {
      entry.lastChangedAt = Date.now();
      // Streaming calls this for every token. An armed coalescing timer can
      // only fire at or before the new due time, and it re-checks then, so
      // there is no need to clear and recreate it each time.
      if (entry.timer !== undefined && entry.coalescing) return;
    }
    clearTimeout(entry.timer);
    entry.coalescing = delay === undefined;
    const fire = () => {
      entry.timer = undefined;
      if (entry.coalescing) {
        const remaining = coalesceDue(entry) - Date.now();
        if (remaining > 0) {
          entry.timer = setTimeout(fire, remaining);
          return;
        }
      }
      void attempt(id).catch(options.onError);
    };
    entry.timer = setTimeout(fire, delay ?? Math.max(0, coalesceDue(entry) - Date.now()));
  };

  const attempt = (id: string): Promise<void> => {
    const entry = pending.get(id);
    if (!entry) return Promise.resolve();
    if (entry.running) return entry.running.promise;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    const revision = entry.revision;
    const promise = Promise.resolve().then(async () => {
      let succeeded = false;
      try {
        const isCurrent = () => pending.get(id) === entry;
        if (!isCurrent()) return;
        if (!await options.save(id, isCurrent)) throw new Error(`Transcript ${id} is not available to save`);
        succeeded = true;
        entry.failures = 0;
        if (pending.get(id) === entry && entry.revision === revision) {
          pending.delete(id);
          options.dirty(id, false);
        }
      } catch (error) {
        // A child removed while its history was loading can reject that
        // read. It no longer owns a save or an error in this queue.
        if (pending.get(id) !== entry) return;
        // An explicit flush also disarms the timer. Keep retrying a failed
        // final write within the same budget even if the stream has ended.
        entry.failures += 1;
        throw error;
      } finally {
        if (entry.running?.promise === promise) entry.running = undefined;
        if (pending.get(id) === entry && succeeded) {
          // A later revision stays dirty and receives its own coalesced save.
          entry.firstChangedAt = Date.now();
          arm(id, entry);
        } else if (pending.get(id) === entry && entry.failures < MAX_SAVE_ATTEMPTS) {
          arm(id, entry, automaticRetryDelay(entry.failures));
        }
      }
    });
    entry.running = { revision, promise };
    return promise;
  };

  /** Save only through the revision captured by the caller. Revisions arriving
   * later stay pending, so a live provider cannot make shutdown wait forever. */
  const flushThrough = async (id: string, targetRevision: number): Promise<void> => {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    const running = entry.running;
    if (running) {
      await running.promise;
      if (running.revision >= targetRevision) return;
      if (pending.get(id) !== entry) return;
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    await attempt(id);
  };

  const schedule = (id: string) => {
    const entry = pending.get(id) ?? { revision: 0, firstChangedAt: Date.now(), failures: 0 };
    entry.revision += 1;
    pending.set(id, entry);
    options.dirty(id, true);
    if (entry.running || entry.failures >= MAX_SAVE_ATTEMPTS) return;
    // New output still coalesces normally, but it cannot shorten a failure
    // backoff that is already armed.
    if (entry.failures > 0 && entry.timer) return;
    arm(id, entry);
  };

  return {
    schedule,
    // Backgrounding and the first recoverable event should only expedite
    // existing work. Never invent a revision, bypass backoff, or keep
    // draining a provider that is still sending output.
    checkpoint: (id?: string) => {
      const request = (entry: PendingSave, key: string) => {
        if (entry.failures || entry.running?.revision === entry.revision) return;
        void flushThrough(key, entry.revision).catch(options.onError);
      };
      if (id === undefined) pending.forEach(request);
      else {
        const entry = pending.get(id);
        if (entry) request(entry, id);
      }
    },
    flush: async (id: string) => {
      schedule(id);
      const revision = pending.get(id)?.revision;
      if (revision !== undefined) await flushThrough(id, revision);
    },
    flushAll: async ({ allowNewRevisions = false }: { allowNewRevisions?: boolean } = {}) => {
      const failed = new Map<string, unknown>();
      for (let pass = 0; pass < 3 && pending.size; pass++) {
        const snapshot = [...pending.entries()].filter(([id]) => !failed.has(id)).map(([id, entry]) => [id, entry.revision] as const);
        if (!snapshot.length) break;
        const results = await Promise.allSettled(snapshot.map(([id, revision]) => flushThrough(id, revision)));
        results.forEach((result, index) => { if (result.status === "rejected") failed.set(snapshot[index][0], result.reason); });
      }
      if (failed.size) throw new Error([...failed.values()].map(String).join("; "));
      // Close can offer an explicit discard choice when output keeps arriving.
      // An update saves through the bounded snapshots above before exiting.
      if (pending.size && !allowNewRevisions) throw new Error("Messages are still arriving. Stop active runs and retry closing to save them all.");
    },
    dispose: () => {
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
    },
    cancel: (id: string) => {
      clearTimeout(pending.get(id)?.timer);
      pending.delete(id);
    },
  };
}
