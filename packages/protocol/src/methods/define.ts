// Builders for registry entries. A method is a command (cmd envelope, receipt, maybe expectRev), a
// query (plain params, side-effect free), or a stream command (plain params, no receipt; §4.1).
import { z } from "zod";
import type { AggregateType, Scope, Tag } from "../primitives.ts";

/**
 * `req`/`opt`/`none` as in the §4.3 table. `reqWithCheckId` is `checks.save`: required when
 * `args.checkId` is given (editing a definition), absent when creating one.
 */
export type ExpectRev = "req" | "opt" | "none" | "reqWithCheckId";

export interface CommandSpec<A extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> {
  kind: "command";
  args: A;
  result: R;
  scope: Scope;
  expectRev: ExpectRev;
  /** The aggregate `expectRev` refers to (the first id in args), or null when there is none. */
  target: AggregateType | null;
  tag: Tag;
}

export interface QuerySpec<P extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> {
  kind: "query";
  params: P;
  result: R;
  scope: Scope;
  tag: Tag;
}

export interface StreamSpec<P extends z.ZodType = z.ZodType> {
  kind: "stream";
  params: P;
  /** Stream commands answer `{}`; they are dropped silently if their target is gone. */
  result: z.ZodObject<Record<never, never>>;
  scope: Scope;
  tag: Tag;
}

export type MethodSpec = CommandSpec | QuerySpec | StreamSpec;

interface Rev {
  expectRev: ExpectRev;
  target: AggregateType | null;
}
export const none: Rev = { expectRev: "none", target: null };
export const req = (target: AggregateType): Rev => ({ expectRev: "req", target });
export const opt = (target: AggregateType): Rev => ({ expectRev: "opt", target });

export function command<A extends z.ZodType, R extends z.ZodType>(
  scope: Scope,
  rev: Rev,
  args: A,
  result: R,
  tag: Tag = "A1",
): CommandSpec<A, R> {
  return { kind: "command", args, result, scope, ...rev, tag };
}

/** Every query needs scope `view` (§2). */
export function query<P extends z.ZodType, R extends z.ZodType>(
  params: P,
  result: R,
  tag: Tag = "A1",
): QuerySpec<P, R> {
  return { kind: "query", params, result, scope: "view", tag };
}

export function stream<P extends z.ZodType>(scope: Scope, params: P): StreamSpec<P> {
  return { kind: "stream", params, result: z.object({}), scope, tag: "A1" };
}

/** Base64 payload of at most `decodedBytes` once decoded. */
export function base64Max(decodedBytes: number) {
  return z.base64().max(Math.ceil(decodedBytes / 3) * 4);
}

export const MiB = 1024 * 1024;
