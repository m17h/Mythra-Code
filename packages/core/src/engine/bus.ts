// The command bus (protocol.md §4): `dispatch(principal, envelope)` checks the method, the scope and
// the params against the protocol registry, routes the command to its handler, and answers with a
// CommandResult. A retry with the same cmd.id gets the stored receipt, applied or rejected; one
// that arrives while the first attempt is still running joins it. Either way nothing runs again.
// Errors map to protocol error codes.
import {
  type CommandName,
  isMethod,
  methodSpec,
  type Principal,
  parseParams,
  type QueryName,
  type RpcError,
  requiredScope,
  type StreamName,
} from "@mythra/protocol";
import { siblingHandlers } from "../attempts/try-another.ts";
import { criteriaHandlers } from "../criteria/commands.ts";
import { findingHandlers } from "../findings/commands.ts";
import { handoffHandlers } from "../handoff/start.ts";
import { commandPayloadHash } from "../store/hash.ts";
import type { TransactionResult } from "../store/store.ts";
import type { CommandMeta } from "./actor.ts";
import { refuseProjectTools } from "./chats.ts";
import { refuseRemoved } from "./cleanup/guard.ts";
import { cleanupRemove } from "./cleanup/remove.ts";
import type { AppliedReceipt, EngineCore } from "./core.ts";
import { EngineError, type StoredRefusal, toEngineError, unsupported } from "./errors.ts";
import { accountHandlers } from "./handlers/accounts.ts";
import { attemptHandlers } from "./handlers/attempts.ts";
import { blobHandlers } from "./handlers/blobs.ts";
import { chatHandlers } from "./handlers/chats.ts";
import { checkoutHandlers } from "./handlers/checkouts.ts";
import { type Handled, type HandlerTable, onGlobal } from "./handlers/context.ts";
import { landHandlers } from "./handlers/land.ts";
import { planHandlers } from "./handlers/plans.ts";
import { projectGitHandlers } from "./handlers/project-git.ts";
import { projectHandlers } from "./handlers/projects.ts";
import { threadHandlers } from "./handlers/threads.ts";
import { turnHandlers } from "./handlers/turns.ts";
import { undoHandlers } from "./handlers/undo.ts";
import { joinInFlight } from "./inflight.ts";
import { runQuery } from "./queries.ts";
import { featureFor } from "./routes.ts";
import { iso } from "./support.ts";

export interface Envelope {
  method: string;
  params?: unknown;
}

export type DispatchReply = { ok: true; result: unknown } | { ok: false; error: RpcError };

const HANDLERS: HandlerTable = {
  ...projectHandlers,
  ...projectGitHandlers,
  ...threadHandlers,
  ...chatHandlers,
  ...turnHandlers,
  ...handoffHandlers,
  ...attemptHandlers,
  ...criteriaHandlers,
  ...findingHandlers,
  ...siblingHandlers,
  ...checkoutHandlers,
  ...blobHandlers,
  ...undoHandlers,
  ...landHandlers,
  ...planHandlers,
  ...accountHandlers,
  "cleanup.remove": cleanupRemove,
};

/**
 * While draining (lifecycle.md E7) no new work starts, but running work must still be able to end:
 * answers, stops and cancels go through, and `engine.drain` can upgrade wait to stop.
 */
const WHILE_DRAINING: ReadonlySet<string> = new Set([
  "request.answer",
  "turn.stop",
  "child.cancel",
  "followUp.cancel",
  "runSession.stop",
  "checks.cancel",
  "review.cancel",
  "terminal.close",
  "draft.set",
  "thread.seen",
  "engine.drain",
]);

/** Commands that capture a binding (`resolveBinding`), so they need the providers detected. */
const CAPTURES_BINDING: ReadonlySet<string> = new Set([
  "thread.create",
  "chat.create",
  "thread.update",
  "turn.send",
  "turn.resolve",
  "queue.release",
  "queue.steer",
  "child.deliverHeld",
  "handoff.start",
  "attempt.tryAnother",
  "attempt.requestChanges",
  "review.start",
  "plan.dispatch",
]);

/** How long such a command waits for the first detection before it answers as before. */
const DETECT_WAIT_MS = 30_000;

/**
 * The port opens before provider detection ends (start-up stays under a second), so a send right
 * after a start (a reopened app, a draft sent at once) waits for detection rather than answering
 * PROVIDER_UNAVAILABLE for a provider that is installed. Found in the M1.9 live smoke.
 */
async function untilDetected(core: EngineCore): Promise<void> {
  const detected = core.ports.providers.whenDetected?.();
  if (!detected) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    detected,
    new Promise<void>((r) => {
      timer = setTimeout(r, DETECT_WAIT_MS);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
}

export async function dispatch(
  core: EngineCore,
  principal: Principal,
  envelope: Envelope,
): Promise<DispatchReply> {
  try {
    return { ok: true, result: await call(core, principal, envelope) };
  } catch (err) {
    const e = toEngineError(err);
    if (e.code === "INTERNAL") core.log(`${envelope.method} failed`, err);
    return { ok: false, error: e.toRpc() };
  }
}

async function call(core: EngineCore, principal: Principal, envelope: Envelope): Promise<unknown> {
  const method = envelope.method;
  if (!isMethod(method)) throw new EngineError("METHOD_NOT_FOUND", `unknown method ${method}`);
  const scope = requiredScope(method);
  if (!principal.scopes.includes(scope)) {
    throw new EngineError("FORBIDDEN", `${method} needs the ${scope} scope`);
  }
  const spec = methodSpec(method);
  if (spec.kind === "query") {
    return runQuery(core, method as QueryName, parseParams(method, envelope.params ?? {}));
  }
  if (spec.kind === "stream") {
    // No receipt and no revision (§4.1): straight to the feature that owns the target.
    const params = parseParams(method, envelope.params ?? {});
    const feature = featureFor(method);
    const stream = feature ? core.ports.features[feature] : null;
    if (!stream?.stream) throw unsupported(method);
    await stream.stream(method as StreamName, params);
    return {};
  }
  if (spec.kind !== "command") throw unsupported(`${method} over dispatch`);
  const { cmd, args } = parseParams(method, envelope.params) as {
    cmd: { id: string; expectRev?: number };
    args: unknown;
  };
  if (spec.expectRev === "req" && cmd.expectRev === undefined) {
    throw new EngineError("INVALID_PARAMS", `${method} needs cmd.expectRev`);
  }
  const meta: CommandMeta = {
    principal,
    id: cmd.id,
    method,
    args,
    ...(cmd.expectRev === undefined ? {} : { expectRev: cmd.expectRev }),
  };
  // A resend of a cmd.id that is still running joins it (inflight.ts) instead of running again.
  return joinInFlight(core, meta, () => execute(core, meta, method as CommandName, args));
}

async function execute(
  core: EngineCore,
  meta: CommandMeta,
  method: CommandName,
  args: unknown,
): Promise<unknown> {
  if (core.state === "stopped" || (core.state === "draining" && !WHILE_DRAINING.has(method))) {
    throw new EngineError("ENGINE_DRAINING", "the engine is stopping", { retryable: true });
  }
  const prior = await priorReceipt(core, meta);
  if (prior !== null) return prior;
  if (CAPTURES_BINDING.has(method)) await untilDetected(core);
  try {
    const handled = await route(core, meta, method, args);
    return reply(meta, handled);
  } catch (err) {
    const e = toEngineError(err);
    if (!e.decision) throw e;
    // A domain refusal is a decision: store it, so a retry gets the same answer (§4.1).
    const r = await core.store.transact({
      command: commandInput(meta),
      outcome: "rejected",
      result: e.toStored(),
      at: iso(core.ports.clock.now()),
    });
    if (r.duplicate) return fromReceipt(meta, r.outcome, r.result, r.appliedAt, r.watermark);
    throw e;
  }
}

async function route(
  core: EngineCore,
  meta: CommandMeta,
  method: CommandName,
  args: unknown,
): Promise<Handled> {
  const ctx = { core, cmd: meta, expectRev: meta.expectRev };
  await refuseProjectTools(core.store, method, args);
  await refuseRemoved(core.store, method, args);
  const handler = HANDLERS[method];
  if (handler) return handler(ctx, args);
  const feature = featureFor(method);
  const port = feature ? core.ports.features[feature] : null;
  const command = port?.command;
  if (!port || !command) throw unsupported(method);
  const base = {
    principal: meta.principal,
    method,
    args,
    expectRev: meta.expectRev,
    commandId: meta.id,
  };
  // Slow I/O (an upstream request, a helper script) runs before the global lane, never inside it.
  const prepared = port.prepare
    ? await port.prepare({ ...base, at: iso(core.ports.clock.now()) })
    : undefined;
  return onGlobal(ctx, async (tx, at) => {
    const call = { ...base, at, ...(prepared === undefined ? {} : { prepared }) };
    tx.result = (await command.call(port, call, tx)) ?? {};
  });
}

function commandInput(meta: CommandMeta) {
  return {
    principal: meta.principal.id,
    id: meta.id,
    method: meta.method,
    args: meta.args,
    ...(meta.expectRev === undefined ? {} : { expectRev: meta.expectRev }),
  };
}

function reply(meta: CommandMeta, h: Handled): unknown {
  const c: TransactionResult = h.commit;
  if (c.duplicate) return fromReceipt(meta, c.outcome, c.result, c.appliedAt, c.watermark);
  return {
    commandId: meta.id,
    duplicate: false,
    appliedAt: c.appliedAt,
    watermark: c.watermark,
    revs: h.tx.revs,
    result: h.tx.result,
  };
}

function fromReceipt(
  meta: CommandMeta,
  outcome: "applied" | "rejected",
  stored: unknown,
  appliedAt: string,
  watermark: string,
): unknown {
  if (outcome === "rejected") throw EngineError.fromStored(stored as StoredRefusal);
  const r = stored as AppliedReceipt;
  return { commandId: meta.id, duplicate: true, appliedAt, watermark, revs: r.revs, result: r.r };
}

/** The stored receipt for (principal, cmd.id), checked before any handler work (§4.1). */
async function priorReceipt(core: EngineCore, meta: CommandMeta): Promise<unknown | null> {
  const row = await core.store.get<{
    outcome: "applied" | "rejected";
    result: string;
    payload_hash: string;
    applied_at: string;
  }>(
    "SELECT outcome, result, payload_hash, applied_at FROM command_receipts WHERE principal = ? AND command_id = ?",
    [meta.principal.id, meta.id],
  );
  if (!row) return null;
  if (row.payload_hash !== commandPayloadHash(meta.method, meta.args, meta.expectRev)) {
    throw new EngineError("COMMAND_ID_REUSED", `command ${meta.id} was used for another command`);
  }
  const watermark = await core.store.watermark();
  return fromReceipt(meta, row.outcome, JSON.parse(row.result), row.applied_at, watermark);
}
