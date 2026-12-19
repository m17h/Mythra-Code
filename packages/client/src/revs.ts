// `cmd.expectRev` (protocol.md §4.1): which aggregate a command targets, and the revision to send.
import {
  type AggregateType,
  type CommandName,
  type ExpectRev,
  ID_PREFIXES,
  methodSpec,
} from "@mythra/protocol";
import { clientError } from "./errors.ts";
import { entityIdOfRef, SINGLETON_ID } from "./store.ts";

const AGGREGATE_PREFIX: Record<Exclude<AggregateType, "settings">, string> = {
  project: ID_PREFIXES.ProjectId,
  checkDefinition: ID_PREFIXES.CheckId,
  checkout: ID_PREFIXES.CheckoutId,
  task: ID_PREFIXES.TaskId,
  criterion: ID_PREFIXES.CriterionId,
  thread: ID_PREFIXES.ThreadId,
  queueEntry: ID_PREFIXES.QueueEntryId,
  request: ID_PREFIXES.RequestId,
  childTask: ID_PREFIXES.ChildTaskId,
  followUp: ID_PREFIXES.FollowUpId,
  runSession: ID_PREFIXES.RunSessionId,
};

/** Reads an entity by store key; `rev`, `threadId` and `taskId` are all this module looks at. */
export type EntityLookup = (type: AggregateType | "turn", id: string) => unknown;

/**
 * The id of the aggregate a command targets: the first id in args with the target's prefix, or,
 * where the table names a target that isn't in args (protocol NOTES.md "Methods"), one hop through
 * the store: `turn.resolve` turnId → its thread, `attempt.tryAnother` sourceThreadId → its task.
 */
export function targetIdOf(
  target: AggregateType,
  args: unknown,
  lookup: EntityLookup,
): string | null {
  if (target === "settings") return SINGLETON_ID;
  const values = Object.values((args ?? {}) as Record<string, unknown>).filter(
    (v): v is string => typeof v === "string",
  );
  const prefix = `${AGGREGATE_PREFIX[target]}_`;
  const direct = values.find((v) => v.startsWith(prefix));
  if (direct) return direct;
  const via = (type: "turn" | "thread", field: string): string | null => {
    const id = values.find((v) =>
      v.startsWith(`${type === "turn" ? ID_PREFIXES.TurnId : ID_PREFIXES.ThreadId}_`),
    );
    const entity = id ? (lookup(type, id) as Record<string, unknown> | undefined) : undefined;
    const out = entity?.[field];
    return typeof out === "string" ? out : null;
  };
  if (target === "thread") return via("turn", "threadId");
  if (target === "task") return via("thread", "taskId");
  return null;
}

/** Whether `rule` requires an expectRev for these args. */
export function expectRevRequired(rule: ExpectRev, args: unknown): boolean {
  if (rule === "req") return true;
  if (rule === "reqWithCheckId") {
    return (args as { checkId?: unknown } | undefined)?.checkId !== undefined;
  }
  return false;
}

/**
 * The expectRev to send. An explicit one always wins. Otherwise, when the registry requires one, it
 * comes from the store (or a newer `revs` entry of an earlier command result). `opt` sends only an
 * explicit one: guessing could turn a harmless edit into a REVISION_CONFLICT.
 */
export function resolveExpectRev(
  method: CommandName,
  args: unknown,
  explicit: number | undefined,
  lookup: EntityLookup,
  knownRevs: ReadonlyMap<string, number>,
): number | undefined {
  if (explicit !== undefined) return explicit;
  const spec = methodSpec(method);
  if (!expectRevRequired(spec.expectRev, args) || !spec.target) return undefined;
  const id = targetIdOf(spec.target, args, lookup);
  const stored = id ? (lookup(spec.target, id) as { rev?: unknown } | undefined)?.rev : undefined;
  const known = id ? knownRevs.get(`${spec.target}:${id}`) : undefined;
  const revs = [stored, known].filter((r): r is number => typeof r === "number");
  if (revs.length === 0) {
    throw clientError(
      "EXPECT_REV_UNKNOWN",
      `${method} needs expectRev for ${spec.target} ${id ?? "(unknown id)"}; subscribe to it or pass expectRev`,
    );
  }
  return Math.max(...revs);
}

/** Records the `revs` of a command result, keyed like `knownRevs` ("type:storeId"). */
export function recordRevs(knownRevs: Map<string, number>, revs: unknown): void {
  if (!revs || typeof revs !== "object") return;
  for (const [key, rev] of Object.entries(revs as Record<string, unknown>)) {
    const at = key.indexOf(":");
    if (at <= 0 || typeof rev !== "number") continue;
    const type = key.slice(0, at);
    const id = entityIdOfRef(type as never, key.slice(at + 1));
    const k = `${type}:${id}`;
    if ((knownRevs.get(k) ?? -1) < rev) knownRevs.set(k, rev);
  }
}
