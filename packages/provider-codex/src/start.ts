// Starting or resuming a thread: what it's told about the user's own tools, the request, and the
// thread Codex answers with.
import { isDeepStrictEqual } from "node:util";
import { type OpenOptions, ProviderError } from "@mythra/provider-kit";
import { mergeConfig } from "./config.ts";
import { RpcReplyError } from "./connection.ts";
import { describeStartFailure } from "./items.ts";
import { ownTools } from "./own-tools.ts";
import type { CodexRuntime, RuntimeSink } from "./runtime.ts";
import { isObject, type JsonObject, str } from "./wire.ts";

export interface ThreadRequest {
  method: "thread/start" | "thread/resume";
  params: JsonObject;
  options: OpenOptions;
  /** The thread can use the plugins installed on the ChatGPT account; a routed one can't. */
  account: boolean;
}

export interface StartedThread {
  threadId: string;
  reply: JsonObject;
}

/**
 * Codex trusts a folder it doesn't know yet when a thread at Ask first starts there, and only from
 * then on says which servers the project itself brings. They'd run unasked, so the thread starts
 * once more with them named. The first one was never used, and Codex keeps nothing of it.
 * quirk: CODEX-048, CODEX-072
 */
export async function startThread(
  rt: CodexRuntime,
  sink: RuntimeSink,
  t: ThreadRequest,
): Promise<StartedThread> {
  const tools = await ownTools(rt, t.options, t.account);
  const told = await tools();
  const first = await request(rt, sink, t, told);
  if (t.method === "thread/resume" || t.options.permissionMode !== "ask") return first;
  const now = await tools();
  if (isDeepStrictEqual(now, told)) return first;
  await rt.request("thread/unsubscribe", { threadId: first.threadId }).catch(() => {});
  return request(rt, sink, t, now);
}

async function request(
  rt: CodexRuntime,
  sink: RuntimeSink,
  { method, params }: ThreadRequest,
  tools: JsonObject,
): Promise<StartedThread> {
  const config = mergeConfig(params.config as JsonObject, tools);
  let reply: JsonObject;
  try {
    reply = await rt.request<JsonObject>(method, { ...params, config }, sink);
  } catch (err) {
    if (!(err instanceof RpcReplyError)) throw err;
    const message = describeStartFailure(err.rpc.message);
    throw new ProviderError(method === "thread/start" ? "protocol" : "resumeFailed", message);
  }
  const threadId = isObject(reply.thread) ? str(reply.thread.id) : undefined;
  if (!threadId) throw new ProviderError("protocol", `${method} returned no thread id`);
  return { threadId, reply };
}
