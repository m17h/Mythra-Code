// The method registry: method name → params/args schema, result schema, required scope (and, for
// commands, the expectRev rule). The engine dispatches from it and the client types its calls by it.
import type { z } from "zod";
import { accountCommands } from "./methods/accounts.ts";
import { agentConfigCommands, agentConfigQueries } from "./methods/agent-config.ts";
import { attemptCommands } from "./methods/attempts.ts";
import { cleanupCommands, cleanupQueries } from "./methods/cleanup.ts";
import type { CommandSpec, MethodSpec, QuerySpec, StreamSpec } from "./methods/define.ts";
import { diskCommands, diskQueries } from "./methods/disk.ts";
import { findingCommands, findingQueries } from "./methods/findings.ts";
import { githubCommands, githubQueries } from "./methods/github.ts";
import { planCommands, planQueries } from "./methods/plans.ts";
import { programUpdateCommands, programUpdateQueries } from "./methods/program-updates.ts";
import { projectCommands } from "./methods/projects.ts";
import { queries } from "./methods/queries.ts";
import { reviewCommands } from "./methods/reviews.ts";
import { streamCommands, systemCommands } from "./methods/system.ts";
import { threadCommands } from "./methods/threads.ts";
import type { Scope } from "./primitives.ts";
import {
  type CommandParams,
  type CommandResult,
  commandParams,
  commandResult,
  HelloParams,
  HelloResult,
} from "./rpc.ts";

export const COMMANDS = {
  ...projectCommands,
  ...threadCommands,
  ...attemptCommands,
  ...findingCommands,
  ...reviewCommands,
  ...systemCommands,
  ...agentConfigCommands,
  ...cleanupCommands,
  ...diskCommands,
  ...accountCommands,
  ...planCommands,
  ...githubCommands,
  ...programUpdateCommands,
} as const;

export const QUERIES = {
  ...queries,
  ...findingQueries,
  ...agentConfigQueries,
  ...cleanupQueries,
  ...diskQueries,
  ...planQueries,
  ...githubQueries,
  ...programUpdateQueries,
} as const;
export const STREAMS = streamCommands;

/** Every method callable after `hello`. */
export const METHODS = { ...COMMANDS, ...QUERIES, ...STREAMS } as const;

/** `hello` is the handshake, not a method of the registry: no scope, and it must come first. */
export const HELLO = { method: "hello", params: HelloParams, result: HelloResult } as const;

export type CommandName = keyof typeof COMMANDS;
export type QueryName = keyof typeof QUERIES;
export type StreamName = keyof typeof STREAMS;
export type MethodName = keyof typeof METHODS;

export const METHOD_NAMES = Object.keys(METHODS) as MethodName[];

type Methods = typeof METHODS;

/** Command args as the caller writes them (before the envelope). */
export type ArgsOf<M extends CommandName> = z.input<(typeof COMMANDS)[M]["args"]>;

/** The JSON-RPC `params` of a method: the cmd envelope for commands, plain params otherwise. */
export type ParamsOf<M extends MethodName> =
  Methods[M] extends CommandSpec<infer A>
    ? CommandParams<z.input<A>>
    : Methods[M] extends QuerySpec<infer P> | StreamSpec<infer P>
      ? z.input<P>
      : never;

/** `params` after parsing (IDs branded): what the engine's handlers receive. */
export type ParsedParamsOf<M extends MethodName> =
  Methods[M] extends CommandSpec<infer A>
    ? CommandParams<z.output<A>>
    : Methods[M] extends QuerySpec<infer P> | StreamSpec<infer P>
      ? z.output<P>
      : never;

/** The JSON-RPC `result` of a method: a CommandResult for commands. */
export type ResultOf<M extends MethodName> =
  Methods[M] extends CommandSpec<z.ZodType, infer R>
    ? CommandResult<z.output<R>>
    : Methods[M] extends QuerySpec<z.ZodType, infer R>
      ? z.output<R>
      : Methods[M] extends StreamSpec
        ? Record<never, never>
        : never;

export function isMethod(name: string): name is MethodName {
  return Object.hasOwn(METHODS, name);
}

export function methodSpec<M extends MethodName>(name: M): Methods[M] {
  return METHODS[name];
}

export function requiredScope(name: MethodName): Scope {
  return (METHODS[name] as MethodSpec).scope;
}

const paramsCache = new Map<MethodName, z.ZodType>();
const resultCache = new Map<MethodName, z.ZodType>();

/** Schema for the full JSON-RPC `params` of `name` (envelope included for commands). */
export function paramsSchema(name: MethodName): z.ZodType {
  let schema = paramsCache.get(name);
  if (!schema) {
    const spec = METHODS[name] as MethodSpec;
    schema = spec.kind === "command" ? commandParams(spec.args) : spec.params;
    paramsCache.set(name, schema);
  }
  return schema;
}

/** Schema for the full JSON-RPC `result` of `name` (CommandResult included for commands). */
export function resultSchema(name: MethodName): z.ZodType {
  let schema = resultCache.get(name);
  if (!schema) {
    const spec = METHODS[name] as MethodSpec;
    schema = spec.kind === "command" ? commandResult(spec.result) : spec.result;
    resultCache.set(name, schema);
  }
  return schema;
}

/** Parses the `params` of a call to `name`. Throws a ZodError (→ INVALID_PARAMS). */
export function parseParams<M extends MethodName>(name: M, params: unknown): ParsedParamsOf<M> {
  return paramsSchema(name).parse(params) as ParsedParamsOf<M>;
}

export function parseResult<M extends MethodName>(name: M, result: unknown): ResultOf<M> {
  return resultSchema(name).parse(result) as ResultOf<M>;
}
