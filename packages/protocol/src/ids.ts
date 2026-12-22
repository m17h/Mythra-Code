// Prefixed, branded IDs (protocol.md §5.1). IDs are opaque to clients: the body is usually a ULID, but
// `dlg_`, `fup_` and `lch_` ids are the prefix + a hash of the command id (subagents.md §3.2,
// followups.md §3), so the body is only checked for a safe alphabet and length.
import { z } from "zod";

export const ID_PREFIXES = {
  HostId: "hst",
  ProjectId: "prj",
  TaskId: "tsk",
  ThreadId: "thr",
  TurnId: "trn",
  QueueEntryId: "que",
  RequestId: "req",
  ItemId: "itm",
  ReceiptId: "rcp",
  CheckId: "chk",
  CheckRunId: "ckr",
  CheckoutId: "cko",
  SnapshotId: "snp",
  CriterionId: "crt",
  EvaluationId: "evl",
  FindingId: "fnd",
  ReviewRunId: "rvw",
  ChildTaskId: "dlg",
  RunSessionId: "rns",
  RunFindId: "rnf",
  TerminalId: "trm",
  OutputId: "out",
  FollowUpId: "fup",
  LaunchId: "lch",
} as const;

export type IdKind = keyof typeof ID_PREFIXES;
export type IdPrefix = (typeof ID_PREFIXES)[IdKind];

/** Body alphabet: ULID (Crockford base32), lowercase hex hashes, and nothing that needs escaping. */
const ID_BODY = "[0-9A-Za-z]{1,64}";

function idSchema<K extends IdKind>(kind: K) {
  const prefix = ID_PREFIXES[kind];
  return z
    .string()
    .regex(new RegExp(`^${prefix}_${ID_BODY}$`), `expected a ${kind} (${prefix}_…)`)
    .brand<K>();
}

export const HostId = idSchema("HostId");
export const ProjectId = idSchema("ProjectId");
export const TaskId = idSchema("TaskId");
export const ThreadId = idSchema("ThreadId");
export const TurnId = idSchema("TurnId");
export const QueueEntryId = idSchema("QueueEntryId");
export const RequestId = idSchema("RequestId");
export const ItemId = idSchema("ItemId");
export const ReceiptId = idSchema("ReceiptId");
export const CheckId = idSchema("CheckId");
export const CheckRunId = idSchema("CheckRunId");
export const CheckoutId = idSchema("CheckoutId");
export const SnapshotId = idSchema("SnapshotId");
export const CriterionId = idSchema("CriterionId");
/** One verdict on a criterion (`CriterionEvaluation`). */
export const EvaluationId = idSchema("EvaluationId");
export const FindingId = idSchema("FindingId");
/** One second opinion: a review of an attempt by another provider (`ReviewRun`). */
export const ReviewRunId = idSchema("ReviewRunId");
/** A delegated sub-agent task (`delegated_tasks` row). Agent tools call it `taskId`. */
export const ChildTaskId = idSchema("ChildTaskId");
export const RunSessionId = idSchema("RunSessionId");
export const RunFindId = idSchema("RunFindId");
export const TerminalId = idSchema("TerminalId");
export const OutputId = idSchema("OutputId");
/** A follow-up record (`follow_ups` row, PLAN M3.19); `fup_` + a hash of the command id. */
export const FollowUpId = idSchema("FollowUpId");
/** A thread an agent launched (`thread_launches` row); `lch_` + a hash of the command id. */
export const LaunchId = idSchema("LaunchId");

export type HostId = z.infer<typeof HostId>;
export type ProjectId = z.infer<typeof ProjectId>;
export type TaskId = z.infer<typeof TaskId>;
export type ThreadId = z.infer<typeof ThreadId>;
export type TurnId = z.infer<typeof TurnId>;
export type QueueEntryId = z.infer<typeof QueueEntryId>;
export type RequestId = z.infer<typeof RequestId>;
export type ItemId = z.infer<typeof ItemId>;
export type ReceiptId = z.infer<typeof ReceiptId>;
export type CheckId = z.infer<typeof CheckId>;
export type CheckRunId = z.infer<typeof CheckRunId>;
export type CheckoutId = z.infer<typeof CheckoutId>;
export type SnapshotId = z.infer<typeof SnapshotId>;
export type CriterionId = z.infer<typeof CriterionId>;
export type EvaluationId = z.infer<typeof EvaluationId>;
export type FindingId = z.infer<typeof FindingId>;
export type ReviewRunId = z.infer<typeof ReviewRunId>;
export type ChildTaskId = z.infer<typeof ChildTaskId>;
export type RunSessionId = z.infer<typeof RunSessionId>;
export type RunFindId = z.infer<typeof RunFindId>;
export type TerminalId = z.infer<typeof TerminalId>;
export type OutputId = z.infer<typeof OutputId>;
export type FollowUpId = z.infer<typeof FollowUpId>;
export type LaunchId = z.infer<typeof LaunchId>;

/** Every ID schema by kind, for code that works across kinds. */
export const ID_SCHEMAS = {
  HostId,
  ProjectId,
  TaskId,
  ThreadId,
  TurnId,
  QueueEntryId,
  RequestId,
  ItemId,
  ReceiptId,
  CheckId,
  CheckRunId,
  CheckoutId,
  SnapshotId,
  CriterionId,
  EvaluationId,
  FindingId,
  ReviewRunId,
  ChildTaskId,
  RunSessionId,
  RunFindId,
  TerminalId,
  OutputId,
  FollowUpId,
  LaunchId,
} as const;

export type IdOf<K extends IdKind> = z.infer<(typeof ID_SCHEMAS)[K]>;

/** Builds an ID from a body the engine generated (a ULID or a hash). Throws on a bad body. */
export function makeId<K extends IdKind>(kind: K, body: string): IdOf<K> {
  return ID_SCHEMAS[kind].parse(`${ID_PREFIXES[kind]}_${body}`) as IdOf<K>;
}

/** Type guard for an untrusted string. */
export function isId<K extends IdKind>(kind: K, value: unknown): value is IdOf<K> {
  return ID_SCHEMAS[kind].safeParse(value).success;
}

const KIND_BY_PREFIX = new Map<string, IdKind>(
  (Object.entries(ID_PREFIXES) as [IdKind, IdPrefix][]).map(([kind, prefix]) => [prefix, kind]),
);

/** The kind of a prefixed ID, or null when the string is not a known, well-formed ID. */
export function idKindOf(value: string): IdKind | null {
  const kind = KIND_BY_PREFIX.get(value.slice(0, value.indexOf("_")));
  return kind && isId(kind, value) ? kind : null;
}
