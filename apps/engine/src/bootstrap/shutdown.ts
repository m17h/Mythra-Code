// Graceful shutdown (lifecycle.md E10). Hooks run newest first, each bounded by what's left of one
// wall-clock budget, so a hook that never settles can't keep the engine alive. Once shutdown starts
// it can't be cancelled, and a second call joins the first. (The lesson of 1.x's hung quit, kept
// for the engine: bound every stop by the wall clock.)

export type ShutdownHook = (reason: string) => void | Promise<void>;

export interface Shutdown {
  /** Register a hook. Returns a function that unregisters it. */
  onShutdown(hook: ShutdownHook): () => void;
  /** Run every hook, then exit with `code`. Resolves only if `exit` returns (tests). */
  shutdown(reason: string, code?: number): Promise<void>;
  readonly started: boolean;
  /** SIGINT, SIGTERM, SIGBREAK (Ctrl+Break to our process group) and SIGHUP (console closed). */
  installSignalHandlers(): void;
}

export interface ShutdownOptions {
  budgetMs?: number;
  exit?: (code: number) => void;
  log?: (msg: string) => void;
}

export function createShutdown(options: ShutdownOptions = {}): Shutdown {
  const budgetMs = options.budgetMs ?? 6_000;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const hooks: ShutdownHook[] = [];
  let running: Promise<void> | null = null;

  const run = async (reason: string, code: number) => {
    options.log?.(`shutdown: ${reason}`);
    const deadline = Date.now() + budgetMs;
    for (const hook of [...hooks].reverse()) {
      const left = deadline - Date.now();
      if (left <= 0) {
        options.log?.("shutdown: budget spent, skipping the remaining hooks");
        break;
      }
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<"timeout">((done) => {
        timer = setTimeout(() => done("timeout"), left);
      });
      try {
        const result = await Promise.race([Promise.resolve().then(() => hook(reason)), timeout]);
        if (result === "timeout") options.log?.("shutdown: a hook ran past the budget");
      } catch (e) {
        options.log?.(`shutdown: hook failed: ${(e as Error).message}`);
      } finally {
        clearTimeout(timer);
      }
    }
    exit(code);
  };

  return {
    onShutdown(hook) {
      hooks.push(hook);
      return () => {
        const i = hooks.indexOf(hook);
        if (i !== -1) hooks.splice(i, 1);
      };
    },
    shutdown(reason, code = 0) {
      running ??= run(reason, code);
      return running;
    },
    get started() {
      return running !== null;
    },
    installSignalHandlers() {
      for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) {
        process.on(signal, () => void this.shutdown(signal));
      }
    },
  };
}
