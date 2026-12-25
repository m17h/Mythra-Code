// Every wire fixture parses, and every registry entry (method, topic, notification, error code) has
// one. Older-version fixtures (fixtures/v<N-1>) must still be accepted after the version adapter.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterFor } from "./downgrade/index.ts";
import { ERROR_CODES, ERROR_DETAILS, type ErrorCode } from "./errors.ts";
import { EngineJson, HealthResponse, TicketResponse } from "./http.ts";
import { HELLO, isMethod, METHOD_NAMES, paramsSchema, resultSchema } from "./registry.ts";
import { HelloParams, HelloResult, JsonRpcFailure, JsonRpcRequest, JsonRpcSuccess } from "./rpc.ts";
import {
  ShellCaptionLayout,
  ShellEngineWait,
  ShellError,
  ShellNavigate,
  ShellUpdates,
  ShellWindowMode,
  ShellWindowState,
} from "./shell.ts";
import { DeltaBatch, DeltaOp, isOpAllowedForTopic, NOTIFICATIONS } from "./subscriptions.ts";
import { TOPIC_NAMES, TOPICS, type TopicName, TopicRef } from "./topics.ts";
import { negotiateProtocol, PROTOCOL_VERSION, SUPPORTED_PROTOCOLS } from "./version.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures");
const dirFor = (version: number) => join(FIXTURES, `v${version}`);

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const jsonFiles = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => ({ name: f.slice(0, -".json".length), path: join(dir, f) }))
    : [];

/** Zod errors are long; show the first issues with their paths. */
function expectParses(
  schema: { safeParse(v: unknown): { success: boolean; error?: unknown } },
  value: unknown,
  what: string,
) {
  const r = schema.safeParse(value);
  if (!r.success) {
    const issues = (r.error as { issues: { path: PropertyKey[]; message: string }[] }).issues;
    const detail = issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("\n");
    expect.fail(`${what} does not parse:\n${detail}`);
  }
}

interface MethodFixture {
  params: unknown;
  result: unknown;
}

const current = dirFor(PROTOCOL_VERSION);

describe(`wire fixtures v${PROTOCOL_VERSION}`, () => {
  const methodFiles = jsonFiles(join(current, "methods"));

  it("has one fixture per registry method, and no fixture for an unknown method", () => {
    const names = methodFiles.map((f) => f.name);
    expect(METHOD_NAMES.filter((m) => !names.includes(m))).toEqual([]);
    expect(names.filter((n) => !isMethod(n))).toEqual([]);
  });

  it.each(methodFiles)(
    "method $name: params and result parse, framed as JSON-RPC",
    ({ name, path }) => {
      if (!isMethod(name)) return;
      const fx = readJson(path) as MethodFixture;
      expectParses(paramsSchema(name), fx.params, `${name} params`);
      expectParses(resultSchema(name), fx.result, `${name} result`);
      expectParses(
        JsonRpcRequest,
        { jsonrpc: "2.0", id: 1, method: name, params: fx.params },
        name,
      );
      expectParses(JsonRpcSuccess, { jsonrpc: "2.0", id: 1, result: fx.result }, name);
    },
  );

  it("has one fixture per topic", () => {
    const names = jsonFiles(join(current, "topics")).map((f) => f.name);
    expect([...TOPIC_NAMES].sort()).toEqual([...names].sort());
  });

  it.each(TOPIC_NAMES)("topic %s: ref, snapshot and deltas parse; ops fit the topic", (topic) => {
    const fx = readJson(join(current, "topics", `${topic}.json`)) as {
      ref: unknown;
      snapshot: unknown;
      deltas: unknown[];
    };
    const ref = TopicRef.parse(fx.ref);
    expect(ref.topic).toBe(topic);
    expectParses(TOPICS[topic as TopicName].snapshot, fx.snapshot, `${topic} snapshot`);
    expect(fx.deltas.length).toBeGreaterThan(0);
    for (const raw of fx.deltas) {
      expectParses(DeltaBatch, raw, `${topic} delta`);
      for (const op of DeltaBatch.parse(raw).ops) {
        expect(isOpAllowedForTopic(topic, op), `${op.op} not allowed on ${topic}`).toBe(true);
      }
    }
  });

  it.each(Object.keys(NOTIFICATIONS))("notification %s parses", (name) => {
    const fx = readJson(join(current, "notifications", `${name}.json`)) as { params: unknown };
    expectParses(NOTIFICATIONS[name as keyof typeof NOTIFICATIONS], fx.params, name);
  });

  it("hello: params and result parse, and the result's protocol is the negotiated one", () => {
    const fx = readJson(join(current, "hello.json")) as MethodFixture;
    expect(HELLO.method).toBe("hello");
    const params = HelloParams.parse(fx.params);
    const result = HelloResult.parse(fx.result);
    expect(result.protocol).toBe(negotiateProtocol(params.protocols));
  });

  it("has an error frame for every error code, with the right numeric code and details", () => {
    const frames = (readJson(join(current, "errors.json")) as unknown[]).map((f) =>
      JsonRpcFailure.parse(f),
    );
    expect(frames.map((f) => f.error.data.code).sort()).toEqual(Object.keys(ERROR_CODES).sort());
    for (const { error } of frames) {
      const code: ErrorCode = error.data.code;
      expect(error.code, code).toBe(ERROR_CODES[code].rpc);
      const details = (ERROR_DETAILS as Partial<Record<ErrorCode, z.ZodType>>)[code];
      if (details) expectParses(details, error.data.details, `${code} details`);
    }
  });

  it("HTTP payloads parse", () => {
    expectParses(HealthResponse, readJson(join(current, "http", "health.json")), "health");
    expectParses(TicketResponse, readJson(join(current, "http", "ticket.json")), "ticket");
    expectParses(EngineJson, readJson(join(current, "http", "engine.json")), "engine.json");
  });

  it("desktop shell payloads parse (the Rust shell's tests serialize to the same files)", () => {
    expectParses(ShellNavigate, readJson(join(current, "shell", "navigate.json")), "navigate");
    expectParses(ShellError, readJson(join(current, "shell", "error.json")), "shell error");
    expectParses(ShellWindowState, readJson(join(current, "shell", "window.json")), "window");
    expectParses(ShellEngineWait, readJson(join(current, "shell", "engine-wait.json")), "wait");
    expectParses(ShellCaptionLayout, readJson(join(current, "shell", "caption.json")), "caption");
    expectParses(ShellWindowMode, readJson(join(current, "shell", "mode.json")), "mode");
    expectParses(ShellUpdates, readJson(join(current, "shell", "updates.json")), "updates");
    const runs = z.record(z.string(), z.array(z.array(DeltaOp)));
    expectParses(runs, readJson(join(current, "shell", "desk-runs.json")), "desk runs");
  });
});

// N−1: the engine still accepts clients one version behind. When N is bumped, the old fixtures stay
// in fixtures/v<N-1> and must keep parsing through the version adapter.
const olderVersions = SUPPORTED_PROTOCOLS.filter((v) => v !== PROTOCOL_VERSION);

describe("older protocol versions", () => {
  it("keeps fixtures for every older version the engine still speaks", () => {
    expect(olderVersions.filter((v) => !existsSync(dirFor(v)))).toEqual([]);
  });

  for (const version of olderVersions) {
    it.each(jsonFiles(join(dirFor(version), "methods")))(
      `v${version} method $name: params are accepted after upgrade`,
      ({ name, path }) => {
        expect(isMethod(name), `${name} was removed without a downgrade rule`).toBe(true);
        if (!isMethod(name)) return;
        const fx = readJson(path) as MethodFixture;
        const upgraded = adapterFor(version).upgradeParams(name, fx.params);
        expectParses(paramsSchema(name), upgraded, `v${version} ${name} params`);
      },
    );
  }
});
