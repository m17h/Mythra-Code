// Subscriptions: sub.open/sub.close, deltas, resnapshots and engine notifications (protocol.md §3).
import { z } from "zod";
import { ENTITY_SCHEMAS, type EntityMap } from "./entities/index.ts";
import { VisualCheckAsk } from "./entities/visuals.ts";
import { ItemId, OutputId } from "./ids.ts";
import { Count, EntityRef, type EntityType, Watermark } from "./primitives.ts";
import { type DeltaOpKind, TOPICS, type TopicName, TopicRef, TopicSnapshot } from "./topics.ts";

export const SubOpenParams = z.object({ topic: TopicRef, since: Watermark.optional() });
export type SubOpenParams = z.infer<typeof SubOpenParams>;

/** An upsert, typed by `ref.type`: `value` is the whole entity. */
export type DeltaUpsert = {
  [K in EntityType]: { op: "upsert"; ref: { type: K; id: string }; value: EntityMap[K] };
}[EntityType];

/**
 * Validates `value` against the schema for `ref.type` (one parse, not a 27-way union), and types
 * the result as {@link DeltaUpsert}.
 */
export const UpsertOp = z
  .object({ op: z.literal("upsert"), ref: EntityRef, value: z.unknown() })
  .transform((o, ctx): DeltaUpsert => {
    const parsed = ENTITY_SCHEMAS[o.ref.type].safeParse(o.value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.issues.push({
          code: "custom",
          message: issue.message,
          input: o.value,
          path: ["value", ...issue.path],
        });
      }
      return z.NEVER;
    }
    return { op: "upsert", ref: o.ref, value: parsed.data } as DeltaUpsert;
  });

export const RemoveOp = z.object({ op: z.literal("remove"), ref: EntityRef });

/** Streaming assistant/reasoning text. */
export const TextOp = z.object({
  op: z.literal("text"),
  itemId: ItemId,
  field: z.literal("text"),
  append: z.string(),
});

/** UTF-8 text decoded on the engine; never splits a code point. */
export const OutputOp = z.object({
  op: z.literal("output"),
  outputId: OutputId,
  offset: Count,
  data: z.string(),
});

export const DeltaOp = z.union([UpsertOp, RemoveOp, TextOp, OutputOp]);
export type DeltaOp = z.output<typeof DeltaOp>;
/** What the engine writes (before the upsert value is typed). */
export type DeltaOpInput = z.input<typeof DeltaOp>;

export const DeltaBatch = z.object({
  subId: z.string().min(1),
  /** 1, 2, 3… per subscription; a gap means resubscribe. */
  n: z.int().positive(),
  watermark: Watermark,
  ops: z.array(DeltaOp),
});
export type DeltaBatch = z.output<typeof DeltaBatch>;

export const SubOpenResult = z
  .object({
    subId: z.string().min(1),
    mode: z.enum(["snapshot", "catchUp"]),
    snapshot: TopicSnapshot.optional(),
    /** Retained batches after `since`, in order. */
    deltas: z.array(DeltaBatch).optional(),
    /** Position after the snapshot or the last catch-up batch. */
    watermark: Watermark,
  })
  .refine((r) => (r.mode === "snapshot" ? r.snapshot !== undefined : r.deltas !== undefined), {
    message: "mode snapshot needs `snapshot`; mode catchUp needs `deltas`",
  });
export type SubOpenResult = z.output<typeof SubOpenResult>;

export const SubCloseParams = z.object({ subId: z.string().min(1) });

export const Resnapshot = z.object({
  subId: z.string().min(1),
  reason: z.enum(["overflow", "scopeChanged", "engineRestart", "schemaChanged"]),
  snapshot: TopicSnapshot,
  watermark: Watermark,
});
export type Resnapshot = z.infer<typeof Resnapshot>;

export const SubClosed = z.object({
  subId: z.string().min(1),
  reason: z.enum(["notFound", "forbidden", "revoked", "deleted"]),
});
export type SubClosed = z.infer<typeof SubClosed>;

export const EngineNotice = z.object({
  kind: z.enum(["draining", "stopping", "diskFull", "diskOk", "updateReady"]),
  message: z.string(),
});
export type EngineNotice = z.infer<typeof EngineNotice>;

/** Engine → client notifications, by method name. */
export const NOTIFICATIONS = {
  "sub.delta": DeltaBatch,
  "sub.resnapshot": Resnapshot,
  "sub.closed": SubClosed,
  "engine.notice": EngineNotice,
  "visual.check": VisualCheckAsk,
} as const;
export type NotificationName = keyof typeof NOTIFICATIONS;
export type NotificationParams<N extends NotificationName> = z.output<(typeof NOTIFICATIONS)[N]>;

/** Whether `op` may appear in a delta batch for `topic` (§3.4 table). */
export function isOpAllowedForTopic(topic: TopicName, op: DeltaOpInput): boolean {
  const spec = TOPICS[topic];
  if (!(spec.ops as readonly DeltaOpKind[]).includes(op.op)) return false;
  if (op.op === "upsert" || op.op === "remove") {
    return (spec.entityTypes as readonly EntityType[]).includes(op.ref.type);
  }
  return true;
}
