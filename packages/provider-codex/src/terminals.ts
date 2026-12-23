// After a Stop, Codex ends the turn but keeps the commands it was running alive as background
// terminals (unified exec), still writing in the checkout. These end the ones a turn started.
// quirk: CODEX-051
// Between turns they also tell whether a thread may lose its process (`hasTerminals`).
import type { CodexRuntime, RuntimeSink } from "./runtime.ts";

/** How long a stopped turn waits for its leftover commands (well under the engine's stop grace). */
const CLEANUP_MS = 5_000;

interface BackgroundTerminal {
  itemId?: unknown;
  processId?: unknown;
}

/**
 * Terminates the thread's background terminals that `commands` (Codex item ids) started, leaving
 * ones from earlier turns alone. Null when all went, else why not. Bounded by CLEANUP_MS; a failed
 * call is reported, never retried.
 */
export async function terminateTurnCommands(
  rt: CodexRuntime,
  threadId: string,
  commands: ReadonlySet<string>,
  sink: RuntimeSink,
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((r) => {
    timer = setTimeout(() => r("timed out"), CLEANUP_MS);
  });
  const work = async (): Promise<string | null> => {
    const list = await rt.request<{ data?: BackgroundTerminal[] } | undefined>(
      "thread/backgroundTerminals/list",
      { threadId, limit: 100 },
      sink,
    );
    let left = 0;
    for (const t of list?.data ?? []) {
      if (typeof t.itemId !== "string" || !commands.has(t.itemId)) continue;
      const r = await rt.request<{ terminated?: unknown } | undefined>(
        "thread/backgroundTerminals/terminate",
        { threadId, processId: String(t.processId) },
        sink,
      );
      if (r?.terminated !== true) left++;
    }
    return left ? `${left} not terminated` : null;
  };
  try {
    return await Promise.race([work(), timeout]);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the thread still has a command running in the background, which ends with Codex. A list
 * that can't be read counts as one, except for a thread Codex unloaded: its terminals are gone.
 * quirk: CODEX-013
 */
export async function hasTerminals(
  rt: CodexRuntime,
  threadId: string,
  sink: RuntimeSink,
): Promise<boolean> {
  try {
    const params = { threadId, limit: 1 };
    const list = await rt.request<{ data?: unknown[] } | undefined>(
      "thread/backgroundTerminals/list",
      params,
      sink,
    );
    return (list?.data?.length ?? 0) > 0;
  } catch {
    return rt.alive && rt.loadedBinding(threadId) !== undefined;
  }
}
