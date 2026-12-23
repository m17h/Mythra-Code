// A model provider Mythra routes Codex threads to, in place of the user's own Codex setup
// (OpenRouter, decisions/0010): what the app-server's environment adds, what each thread's params
// name, and who pays. Nothing of it is ever written to the user's config.toml. quirk: CODEX-005
import type { AuthSource } from "@mythra/protocol";
import { type OpenOptions, ProviderError } from "@mythra/provider-kit";
import type { ThreadRoute } from "./config.ts";
import { RpcReplyError } from "./connection.ts";
import type { CodexRuntime } from "./runtime.ts";
import { isObject, type JsonObject, str } from "./wire.ts";

export interface CodexRoute {
  /** The `model_providers` id every thread names; `thread/start|resume` must answer with it. */
  readonly modelProvider: string;
  /** Added to the app-server's environment (the key's variable). Throws when it can't run. */
  env(): Promise<Record<string, string>>;
  /** The thread's model provider and the config it adds, for its params. */
  thread(o: OpenOptions): ThreadRoute;
  /** Who pays, read in place of Codex's `account/read` before every billed request. */
  auth(): Promise<AuthSource>;
}

/**
 * A thread Codex started or resumed on another model provider than the route's would bill the
 * wrong account, so it's refused before any turn is sent. quirk: OPENROUTER-005
 */
export function checkRoutedProvider(route: CodexRoute, reported: string | undefined): void {
  if (reported === route.modelProvider) return;
  throw new ProviderError(
    "billingAmbiguous",
    `Codex opened the thread on model provider "${reported ?? "unknown"}", not ` +
      `"${route.modelProvider}"; nothing was sent.`,
  );
}

/** A session's payer changed (a replaced key): its billed requests are refused. */
export function routeChanged(auth: AuthSource): ProviderError {
  return new ProviderError(
    "billingAmbiguous",
    `The ${auth.label} changed since this session opened; nothing was sent.`,
  );
}

/**
 * Before resuming, the thread's own record says which provider bills it, and whether another
 * process (the user's terminal or Desktop, in the shared home) is running it right now.
 * quirk: CODEX-024, CODEX-039
 */
export async function nativeProvider(
  rt: CodexRuntime,
  threadId: string,
): Promise<string | undefined> {
  let r: JsonObject;
  try {
    r = await rt.request<JsonObject>("thread/read", { threadId, includeTurns: false });
  } catch (err) {
    // Only Codex's own "no" means the thread is gone. A crash or a lost reply says nothing about
    // it, and must not start the user over without the conversation.
    if (!(err instanceof RpcReplyError)) throw err;
    throw new ProviderError("resumeFailed", err.message);
  }
  const thread = isObject(r.thread) ? r.thread : {};
  const status = isObject(thread.status) ? str(thread.status.type) : undefined;
  if (status === "active" && rt.loadedBinding(threadId) === undefined) {
    throw new ProviderError(
      "resumeFailed",
      "Another Codex process is running this thread right now.",
    );
  }
  return str(thread.modelProvider);
}
