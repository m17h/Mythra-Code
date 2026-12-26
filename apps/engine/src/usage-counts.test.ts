// The promises of the anonymous usage counts the engine process keeps (decisions/0023): a dev build never
// sends, and no private model name leaves the computer.
import { PRICING_TABLE } from "@mythra/usage";
import { expect, it } from "vitest";
import { createUsageCounts, doNotTrack, osMajor, publicModel } from "./usage-counts.ts";

const RELEASE = "com.kiwi.harness";
const make = (o: { appId?: string; dev?: boolean; env?: NodeJS.ProcessEnv }) =>
  createUsageCounts({
    appId: RELEASE,
    version: "2.0.0",
    dev: false,
    env: {},
    pricing: () => PRICING_TABLE,
    inUse: () => true,
    ...o,
  });

it("sends from the release and the beta, never from a dev build or another flavor", () => {
  expect(make({})?.app.channel).toBe("stable");
  expect(make({ appId: "com.mythra.code.beta" })?.app.channel).toBe("beta");
  expect(make({ dev: true })).toBeNull();
  const env = { MYTHRA_USAGE_URL: "https://usage.mythra.work/v1/report" };
  expect(make({ dev: true, env })).toBeNull();
  for (const flavor of ["dev", "staging", "perf"])
    expect(make({ appId: `com.mythra.code.${flavor}` })).toBeNull();
});

it("goes by DO_NOT_TRACK", () => {
  expect(make({ env: { DO_NOT_TRACK: "1" } })?.blocked).toBe(true);
  expect(doNotTrack({ DO_NOT_TRACK: "0" })).toBe(false);
  expect(doNotTrack({})).toBe(false);
});

it.each([
  ["claude", "opus", "claude-opus-5-6"],
  ["claude", "claude-opus-7-20270101[1m]", "claude-opus-7"],
  ["codex", "gpt-7.1-sol", "gpt-7.1-sol"],
  ["cursor", "composer-2", "composer-2"],
  ["codex", "acme-internal-coder", "other"],
  ["codex", "ft:gpt-5.4:acme:billing:abc123", "other"],
  ["codex", "gpt-acme", "other"],
  ["openrouter", "acme/private-model", "other"],
])("names a %s model only when it's public: %s", (provider, model, id) => {
  expect(publicModel(PRICING_TABLE, provider, model, new Date("2026-12-26"))).toBe(id);
});

it("knows the OS's major version", () => {
  expect(osMajor("win32", "10.0.26300")).toBe(11);
  expect(osMajor("win32", "10.0.19045")).toBe(10);
  expect(osMajor("darwin", "25.1.0")).toBe(26);
  expect(osMajor("darwin", "24.6.0")).toBe(15);
});
