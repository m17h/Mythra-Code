// Valid entities for tests. Each builder parses its result with the protocol schema, so a builder
// can't drift from the wire contract; pass overrides for the fields a test cares about.
import { ENTITY_SCHEMAS, type EntityMap, type EntityType } from "@mythra/protocol";

export const TEST_HOST_ID = "hst_TESTHOST";
export const TEST_TIME = "2026-12-19T10:00:00.000Z";

type Overrides = Record<string, unknown>;

function build<K extends EntityType>(type: K, base: Overrides, overrides: Overrides): EntityMap[K] {
  return ENTITY_SCHEMAS[type].parse({ ...base, ...overrides }) as EntityMap[K];
}

const binding = {
  provider: "claude",
  model: "claude-opus-5-5",
  effort: "high",
  permissionMode: "acceptEdits",
  accessLevel: "autoEdit",
  authFingerprint: "fp0",
  billing: "subscription",
  checkoutId: null,
  checkoutIdentity: null,
  isolated: false,
};

export const makeThread = (o: Overrides & { id: string }) =>
  build(
    "thread",
    {
      rev: 1,
      projectId: "prj_P1",
      taskId: "tsk_T1",
      label: "A",
      title: "A thread",
      binding,
      checkoutId: null,
      lineage: { kind: "root" },
      state: "open",
      review: "unreviewed",
      activity: "idle",
      hold: null,
      activeTurnId: null,
      latestReceiptId: null,
      createdAt: TEST_TIME,
      updatedAt: TEST_TIME,
    },
    o,
  );

export const makeTurn = (o: Overrides & { id: string; threadId: string; seq: number }) =>
  build(
    "turn",
    {
      rev: 1,
      input: { text: "Go on" },
      origin: "user",
      binding,
      runtime: { generation: 1 },
      stopRequested: false,
      status: "completed",
      delivery: "accepted",
      createdAt: TEST_TIME,
    },
    o,
  );

export const makeItem = (o: Overrides & { id: string; threadId: string; seq: number }) =>
  build("item", { turnId: null, at: TEST_TIME, type: "assistant", text: "", streaming: false }, o);

export const makeRequest = (o: Overrides & { id: string; threadId: string }) =>
  build(
    "request",
    {
      rev: 1,
      turnId: "trn_R1",
      runtimeGeneration: 1,
      kind: "approval",
      blocking: true,
      state: "open",
      prompt: { kind: "approval", action: "command", title: "Run tests", command: "pnpm test" },
      options: [
        { id: "allow", label: "Allow", kind: "allow" },
        { id: "deny", label: "Deny", kind: "deny" },
      ],
      createdAt: TEST_TIME,
    },
    o,
  );

export const makeDeskEntry = (o: Overrides & { id: string }) =>
  build(
    "deskEntry",
    {
      hostId: TEST_HOST_ID,
      bucket: 1,
      kind: "approval",
      projectId: "prj_P1",
      title: "Approve a command",
      detail: "pnpm test",
      since: TEST_TIME,
      refs: {},
    },
    o,
  );

export const makeChildTask = (
  o: Overrides & { id: string; parentThreadId: string; childThreadId: string },
) =>
  build(
    "childTask",
    {
      rev: 1,
      parentTurnId: "trn_P1",
      rootThreadId: o.parentThreadId,
      depth: 1,
      title: "A child",
      role: "general",
      provider: "codex",
      model: "gpt-5",
      isolation: "shared",
      checkoutPath: "C:\\repo",
      access: "autoEdit",
      ceilingAtLaunch: "autoEdit",
      billing: { source: "subscription", label: "ChatGPT Pro" },
      launchApproval: "notRequired",
      status: "running",
      delivery: "none",
      createdAt: TEST_TIME,
    },
    o,
  );

const zeroUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  estimatedCostUsd: 0,
  billing: "subscription",
};

export const makeUsageSummary = (o: Overrides = {}) =>
  build(
    "usageSummary",
    { today: zeroUsage, month: zeroUsage, byProvider: {}, pricingTableDate: "2026-12-01" },
    o,
  );

export const makeRelayStatus = (o: Overrides = {}) =>
  build(
    "relayStatus",
    {
      configured: false,
      helperPresent: false,
      deployedSkills: 0,
      lastSync: null,
      agents: {},
      errors: [],
    },
    o,
  );

export const makeSettings = (o: Overrides = {}) =>
  build(
    "settings",
    {
      rev: 1,
      providers: {},
      engine: { keepRunningInBackground: false, idleExitMinutes: 10 },
      editor: {},
      terminal: {},
      voice: {},
      relay: { hintDismissed: false },
      worktrees: { root: "C:\\mw" },
      remote: { hosts: [], origins: [] },
    },
    o,
  );

export const makeEngineStatus = (o: Overrides = {}) =>
  build(
    "engine",
    {
      hostId: TEST_HOST_ID,
      hostName: "TEST-PC",
      version: "2.0.0-test",
      instanceId: "inst0",
      protocol: 1,
      state: "ready",
      background: false,
      dispatch: "open",
      disk: { dataBytes: 0, worktreeBytes: 0, freeBytes: 1 },
      clients: 1,
      activeTurns: 0,
      activeRunSessions: 0,
    },
    o,
  );
