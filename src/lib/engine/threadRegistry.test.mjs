// Thread registry against the App.tsx write sites it replaces (slice 1B).
// Like the other *.test.mjs files that import app modules, this needs a Node
// loader that resolves extensionless imports to .ts and transforms TypeScript
// (plain type stripping rejects the parameter properties in remote/host).
import test from "node:test";
import assert from "node:assert/strict";

// Real storage path: an in-memory browser cache and a recorded native bridge.
const cache = new Map();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key) => cache.has(key) ? cache.get(key) : null,
  setItem: (key, value) => { cache.set(key, String(value)); },
  removeItem: (key) => { cache.delete(key); },
} });
const nativeWrites = [];
globalThis.window = { addEventListener() {}, __TAURI_INTERNALS__: { invoke: async (command, args) => {
  if (command === "state_write") nativeWrites.push(args);
  return null;
} } };

const { flushPendingStateWrites, loadStored, readStoredRaw, storeValue, withRemoteStateCommit } = await import("../storage.ts");
const { rememberSidebarThread, forgetSidebarThread, reconcileSidebarIndex, compactSidebarIndex, MAX_REMEMBERED_THREADS } = await import("../threadList.ts");
const { normalizedProjectPath } = await import("../paths.ts");
const { providerFromThread } = await import("../threadProvider.ts");
const { withoutHostPreference: hostWithoutHostPreference } = await import("../remote/host/executionPreferences.ts");
const { rebasePersistedIntent: hookRebasePersistedIntent } = await import("../../hooks/usePersistedState.ts");
const {
  THREAD_REGISTRY_KEYS,
  createThreadRegistry,
  rebasePersistedIntent,
  sanitizeThreadReasoningRecords,
  withoutHostPreference,
} = await import("./threadRegistry.ts");

const K = THREAD_REGISTRY_KEYS;
const thread = (id, extra = {}) => ({ id, name: `Thread ${id}`, preview: `preview ${id}`, cwd: "/work/app", updatedAt: 100, modelProvider: "openai", ...extra });

/** Seed real storage, as a previous session would have left it. */
function seed(values) {
  cache.clear();
  for (const [key, value] of Object.entries(values)) storeValue(key, value);
}

/** Records every write and lets a test drive deferral and adoption. */
function recording(initial = {}) {
  const stored = new Map(Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)]));
  const writes = [];
  const adopters = new Map();
  let fenced = null;
  const deferred = [];
  return {
    writes, stored,
    raw: (key) => stored.get(key),
    persistence: {
      load: (key, fallback) => stored.has(key) ? JSON.parse(stored.get(key)) : fallback,
      store: (key, value) => { const json = JSON.stringify(value); stored.set(key, json); writes.push([key, json]); },
      deferUntilAdopted: (key, mutation) => { if (fenced !== key) return false; deferred.push(mutation); return true; },
      subscribeAdoption: (key, listener) => { adopters.set(key, listener); return () => adopters.delete(key); },
    },
    fence: (key) => { fenced = key; },
    adopt: (key, value) => {
      stored.set(key, JSON.stringify(value));
      adopters.get(key)?.(value);
      fenced = null;
      for (const mutation of deferred.splice(0)) mutation();
    },
    adopterKeys: () => [...adopters.keys()].sort(),
  };
}

// ---------------------------------------------------------------------------
// Transcriptions of the App.tsx write sites. Each returns what App would store,
// or `undefined` when App skips the write.
// ---------------------------------------------------------------------------
const app = {
  // App.tsx:2858-2863
  rememberThread: (index, t) => rememberSidebarThread(index ?? {}, t),
  // App.tsx:2869-2873
  forgetThreadSidebarEntry: (index, id) => forgetSidebarThread(index ?? {}, id),
  // App.tsx:2850-2856
  bindThreadToProject: (current, id, path) => {
    current ??= {};
    if (current[id] && normalizedProjectPath(current[id]) === normalizedProjectPath(path)) return undefined;
    return { ...current, [id]: path };
  },
  // App.tsx:7766-7772
  unbindThreadProject: (bindings, id) => {
    bindings ??= {};
    if (!(id in bindings)) return undefined;
    const next = { ...bindings }; delete next[id]; return next;
  },
  // App.tsx:7814-7817 (value update through usePersistedState)
  toggleThreadPin: (pinned, id) => pinned.includes(id) ? pinned.filter((x) => x !== id) : [...pinned, id],
  // App.tsx:7763
  unpinDeleted: (current, id) => current.includes(id) ? current.filter((x) => x !== id) : current,
  // App.tsx:7578-7580
  archive: (current, bindings, t, label, archivedAt) => {
    const path = normalizedProjectPath(bindings?.[t.id] || t.cwd);
    const provider = providerFromThread(t, "openai");
    return [{ id: t.id, label, path, archivedAt, provider }, ...current.filter((entry) => entry.id !== t.id)];
  },
  // App.tsx:7675, 7752
  restore: (current, id) => current.filter((entry) => entry.id !== id),
  // App.tsx:2221-2223
  persistThreadModel: (current, id, model) => current[id] === model ? current : { ...current, [id]: model },
  // App.tsx:2225-2232
  persistThreadReasoning: (current, id, reasoning) => {
    const existing = current[id];
    return existing?.reasoningEffort === reasoning.reasoningEffort && existing.ultra === reasoning.ultra ? current : { ...current, [id]: reasoning };
  },
  // App.tsx:2426-2433, 2435-2442, 7753-7758, 7773-7778
  forgetKey: (current, id) => { if (!(id in current)) return current; const next = { ...current }; delete next[id]; return next; },
  // App.tsx:2407, 8069, 8129 …; useTurnRunner.ts:1195
  setWorktree: (current, id, record) => ({ ...current, [id]: record }),
  // App.tsx:6308
  setHandoff: (current, id, handoff) => ({ ...current, [id]: handoff }),
};

/** usePersistedState drops identity-equal results without writing. */
const persisted = (current, next) => Object.is(current, next) ? undefined : next;

function lastWrite(rec, key) {
  const hits = rec.writes.filter(([k]) => k === key);
  return hits.length ? hits[hits.length - 1][1] : undefined;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

test("loads every key through loadStored with App's startup normalization", () => {
  const long = "x".repeat(5000);
  const known = {
    a: { ...thread("a"), preview: long, turns: [{ id: "turn", items: [] }] },
    legacy: { cwd: "/w", updatedAt: 5, modelProvider: "claude" },
    broken: { cwd: 4 },
  };
  const reasoning = { a: { reasoningEffort: "ultra", ultra: true }, b: { reasoningEffort: "high", ultra: false }, c: { reasoningEffort: "nope" }, d: null };
  const worktrees = { a: { threadId: "a", path: "/wt/a", status: "active" } };
  seed({
    [K.knownThreads]: known, [K.threadProjects]: { a: "/work/app/" }, [K.threadWorktrees]: worktrees,
    [K.pinnedThreads]: ["b", "a"], [K.archivedThreads]: [{ id: "z", label: "Z", path: "/w", archivedAt: 1, provider: "claude" }],
    [K.threadModels]: { a: "m" }, [K.threadReasoning]: reasoning, [K.threadExecutionPreferences]: { a: { permission: "ask" } },
    [K.threadHandoffs]: { a: { sourceThreadId: "s" } },
  });
  const registry = createThreadRegistry();
  const state = registry.getState();
  // App.tsx:607
  assert.deepEqual(state.knownThreads, compactSidebarIndex(loadStored(K.knownThreads, {})));
  assert.equal(state.knownThreads.a.turns, undefined);
  assert.ok(state.knownThreads.a.preview.length < long.length);
  assert.deepEqual(Object.keys(state.knownThreads).sort(), ["a", "legacy"]);
  // App.tsx:927 init, App.tsx:595 sanitizer
  assert.deepEqual(state.threadReasoning, { a: { reasoningEffort: "max", ultra: false }, b: { reasoningEffort: "high", ultra: false } });
  // The rest load as stored.
  for (const field of ["threadProjects", "threadWorktrees", "pinnedThreads", "archivedThreads", "threadModels", "threadExecutionPreferences", "threadHandoffs"]) {
    assert.equal(JSON.stringify(state[field]), readStoredRaw(K[field]), field);
  }
  // Loading never writes.
  assert.equal(readStoredRaw(K.threadReasoning), JSON.stringify(reasoning));
  registry.dispose();
});

test("an empty install loads App's defaults", () => {
  cache.clear();
  const registry = createThreadRegistry({ persistence: recording().persistence });
  assert.deepEqual(registry.getState(), {
    knownThreads: {}, threadProjects: {}, threadWorktrees: {}, pinnedThreads: [], archivedThreads: [],
    threadModels: {}, threadReasoning: {}, threadExecutionPreferences: {}, threadHandoffs: {},
  });
});

test("reasoning sanitizer keeps App's output for every effort", () => {
  for (const effort of ["low", "medium", "high", "xhigh", "max", "ultra", "minimal", "", 3]) {
    const out = sanitizeThreadReasoningRecords({ t: { reasoningEffort: effort, ultra: true } });
    const valid = ["low", "medium", "high", "xhigh", "max"].includes(effort) || effort === "ultra";
    assert.deepEqual(out, valid ? { t: { reasoningEffort: effort === "ultra" ? "max" : effort, ultra: false } } : {}, String(effort));
  }
  assert.deepEqual(sanitizeThreadReasoningRecords([]), {});
  assert.deepEqual(sanitizeThreadReasoningRecords(null), {});
});

// ---------------------------------------------------------------------------
// Byte-identical writes through real storage
// ---------------------------------------------------------------------------

test("every action stores the same JSON App stores, through storeValue", async () => {
  const start = {
    [K.knownThreads]: { a: thread("a", { updatedAt: 3 }), b: thread("b", { updatedAt: 2, modelProvider: "claude" }) },
    [K.threadProjects]: { a: "/work/app" },
    [K.threadWorktrees]: { a: { threadId: "a", projectId: "p", projectPath: "/work/app", path: "/wt/a", branch: "x", baseCommit: "c", gitDir: "/g", createdAt: 1, status: "active" } },
    [K.pinnedThreads]: ["a"],
    [K.archivedThreads]: [{ id: "old", label: "Old", path: "/work/app", archivedAt: 1, provider: "openai" }],
    [K.threadModels]: { a: "gpt" },
    [K.threadReasoning]: { a: { reasoningEffort: "high", ultra: false } },
    [K.threadExecutionPreferences]: { a: { permission: "ask", serviceTier: "fast", model: "m" } },
    [K.threadHandoffs]: { a: { sourceThreadId: "s", sourceTitle: "S", sourceProvider: "openai", sourceModel: "m", workspacePath: "/w", targetProvider: "claude", createdAt: 1 } },
  };
  seed(start);
  const registry = createThreadRegistry();
  const s = (key) => JSON.parse(readStoredRaw(key));
  const expect = (key, value) => assert.equal(readStoredRaw(key), JSON.stringify(value), key);

  let want = app.rememberThread(s(K.knownThreads), thread("c", { updatedAt: 9, preview: "p".repeat(4000), turns: [{ id: "t", items: [] }] }));
  registry.rememberThread(thread("c", { updatedAt: 9, preview: "p".repeat(4000), turns: [{ id: "t", items: [] }] }));
  expect(K.knownThreads, want);

  want = app.rememberThread(s(K.knownThreads), { ...s(K.knownThreads).a, name: "Renamed" });
  registry.rememberThread({ ...registry.getState().knownThreads.a, name: "Renamed" });
  expect(K.knownThreads, want);

  want = app.forgetThreadSidebarEntry(s(K.knownThreads), "b");
  registry.forgetThread("b");
  expect(K.knownThreads, want);

  const runtime = [thread("r1", { updatedAt: 50 }), thread("a", { updatedAt: 60, name: "From runtime" })];
  want = reconcileSidebarIndex(s(K.knownThreads), runtime);
  assert.equal(JSON.stringify(registry.reconcileKnownThreads(runtime)), JSON.stringify(want));
  expect(K.knownThreads, want);

  want = app.bindThreadToProject(s(K.threadProjects), "c", "C:\\src\\app\\");
  registry.bindThreadToProject("c", "C:\\src\\app\\");
  expect(K.threadProjects, want);
  want = app.unbindThreadProject(s(K.threadProjects), "a");
  registry.unbindThreadProject("a");
  expect(K.threadProjects, want);

  const record = { ...s(K.threadWorktrees).a, status: "missing" };
  want = app.setWorktree(s(K.threadWorktrees), "a", record);
  registry.setThreadWorktree("a", record);
  expect(K.threadWorktrees, want);
  want = app.forgetKey(s(K.threadWorktrees), "a");
  registry.removeThreadWorktree("a");
  expect(K.threadWorktrees, want);

  want = app.toggleThreadPin(s(K.pinnedThreads), "c");
  registry.togglePinned("c");
  expect(K.pinnedThreads, want);
  want = app.toggleThreadPin(s(K.pinnedThreads), "a");
  registry.togglePinned("a");
  expect(K.pinnedThreads, want);

  registry.bindThreadToProject("a", "/work/other/");
  const archivedThread = s(K.knownThreads).a;
  want = app.archive(s(K.archivedThreads), s(K.threadProjects), archivedThread, "Renamed", 1234);
  registry.archive(archivedThread, "Renamed", 1234);
  expect(K.archivedThreads, want);
  assert.equal(readStoredRaw(K.archivedThreads).startsWith('[{"id":"a","label":"Renamed","path":"/work/other","archivedAt":1234,"provider":"openai"}'), true);
  want = app.archive(s(K.archivedThreads), s(K.threadProjects), { ...archivedThread, modelProvider: "something" }, "Again", 1235);
  registry.archive({ ...archivedThread, modelProvider: "something" }, "Again", 1235);
  expect(K.archivedThreads, want);
  want = app.restore(s(K.archivedThreads), "a");
  registry.restore("a");
  expect(K.archivedThreads, want);

  want = app.persistThreadModel(s(K.threadModels), "c", "claude-model");
  registry.setThreadModel("c", "claude-model");
  expect(K.threadModels, want);
  want = app.forgetKey(s(K.threadModels), "a");
  registry.forgetThreadModel("a");
  expect(K.threadModels, want);

  want = app.persistThreadReasoning(s(K.threadReasoning), "a", { reasoningEffort: "low", ultra: false });
  registry.setThreadReasoning("a", { reasoningEffort: "low", ultra: false });
  expect(K.threadReasoning, want);
  want = app.forgetKey(s(K.threadReasoning), "a");
  registry.forgetThreadReasoning("a");
  expect(K.threadReasoning, want);

  want = hostWithoutHostPreference(s(K.threadExecutionPreferences), "a", "permission");
  registry.clearExecutionPreference("a", "permission");
  expect(K.threadExecutionPreferences, want);
  want = hostWithoutHostPreference(s(K.threadExecutionPreferences), "a", "serviceTier");
  registry.clearExecutionPreference("a", "serviceTier");
  expect(K.threadExecutionPreferences, want);

  const handoff = { sourceThreadId: "x", sourceTitle: "X", sourceProvider: "claude", sourceModel: "m", workspacePath: "/w", targetProvider: "openai", createdAt: 2 };
  want = app.setHandoff(s(K.threadHandoffs), "c", handoff);
  registry.setHandoff("c", handoff);
  expect(K.threadHandoffs, want);
  want = app.forgetKey(s(K.threadHandoffs), "a");
  registry.forgetHandoff("a");
  expect(K.threadHandoffs, want);

  // Same bytes reach the native store and read back through loadStored.
  await flushPendingStateWrites();
  for (const field of Object.keys(K)) {
    const last = nativeWrites.filter((write) => write.key === K[field]).at(-1);
    assert.equal(JSON.stringify(last.value), readStoredRaw(K[field]), field);
    assert.equal(JSON.stringify(loadStored(K[field], null)), JSON.stringify(registry.getState()[field]), field);
  }
  registry.dispose();
});

// ---------------------------------------------------------------------------
// Write counts: the registry writes exactly when App writes
// ---------------------------------------------------------------------------

test("direct keys write when App writes, even without a change", () => {
  const rec = recording({ [K.knownThreads]: { a: thread("a") }, [K.threadProjects]: { a: "/work/app" } });
  const registry = createThreadRegistry({ persistence: rec.persistence });
  const count = (key) => rec.writes.filter(([k]) => k === key).length;

  registry.forgetThread("missing"); // App.tsx:2869 always calls storeValue
  assert.equal(count(K.knownThreads), 1);
  assert.equal(lastWrite(rec, K.knownThreads), JSON.stringify({ a: thread("a") }));
  registry.rememberThread(registry.getState().knownThreads.a); // App.tsx:2858 always writes
  assert.equal(count(K.knownThreads), 2);
  registry.reconcileKnownThreads([]); // App.tsx:3190 always writes
  assert.equal(count(K.knownThreads), 3);

  registry.repairKnownThreads({}, new Set()); // App.tsx:2894 writes only on change
  assert.equal(count(K.knownThreads), 3);
  rec.stored.clear();
  const poisoned = recording({ [K.knownThreads]: { root: thread("root", { parentThreadId: "x", agentRole: "r", threadSource: "subagent" }), kid: thread("kid") } });
  const repaired = createThreadRegistry({ persistence: poisoned.persistence });
  repaired.repairKnownThreads({ kid: { rootThreadId: "root" } });
  assert.equal(poisoned.writes.length, 1);
  assert.deepEqual(JSON.parse(poisoned.writes[0][1]).root, { id: "root", name: "Thread root", preview: "preview root", cwd: "/work/app", updatedAt: 100, modelProvider: "openai" });

  registry.bindThreadToProject("a", "/work/app/"); // normalized equal: App.tsx:2852 returns
  assert.equal(count(K.threadProjects), 0);
  registry.bindThreadToProject("a", "/work/else");
  assert.equal(count(K.threadProjects), 1);
  assert.equal(lastWrite(rec, K.threadProjects), JSON.stringify({ a: "/work/else" }));
  registry.unbindThreadProject("nope"); // App.tsx:7767 checks presence
  assert.equal(count(K.threadProjects), 1);
});

test("persisted keys skip identity-equal results, like usePersistedState", () => {
  const rec = recording({
    [K.threadModels]: { a: "m" }, [K.threadReasoning]: { a: { reasoningEffort: "high", ultra: false } },
    [K.pinnedThreads]: ["a"], [K.archivedThreads]: [], [K.threadHandoffs]: {}, [K.threadWorktrees]: {},
    [K.threadExecutionPreferences]: { a: { model: "m" } },
  });
  const registry = createThreadRegistry({ persistence: rec.persistence });
  const before = rec.writes.length;
  registry.setThreadModel("a", "m");
  registry.forgetThreadModel("zz");
  registry.setThreadReasoning("a", { reasoningEffort: "high", ultra: false });
  registry.forgetThreadReasoning("zz");
  registry.setPinned("a", true);
  registry.setPinned("zz", false);
  registry.forgetHandoff("zz");
  registry.removeThreadWorktree("zz");
  registry.clearExecutionPreference("a", "permission"); // App.tsx:2481 gate
  registry.clearExecutionPreference("zz", "serviceTier");
  registry.update("threadModels", (current) => current);
  assert.equal(rec.writes.length, before);

  // Filtering always makes a new array, so App writes on restore even when absent.
  registry.restore("zz");
  assert.equal(rec.writes.length, before + 1);
  assert.equal(lastWrite(rec, K.archivedThreads), "[]");
  // Unpin through the delete path.
  registry.setPinned("a", false);
  assert.equal(lastWrite(rec, K.pinnedThreads), JSON.stringify(app.unpinDeleted(["a"], "a")));
  registry.setPinned("b", true);
  assert.equal(lastWrite(rec, K.pinnedThreads), JSON.stringify(["b"]));
});

test("rememberThread keeps the 500-thread cap and newest-first pruning", () => {
  const index = {};
  for (let i = 0; i < MAX_REMEMBERED_THREADS; i += 1) index[`t${i}`] = thread(`t${i}`, { updatedAt: i + 10 });
  const rec = recording({ [K.knownThreads]: index });
  const registry = createThreadRegistry({ persistence: rec.persistence });
  const added = thread("new", { updatedAt: 1 });
  const want = app.rememberThread(compactSidebarIndex(index), added);
  registry.rememberThread(added);
  assert.equal(lastWrite(rec, K.knownThreads), JSON.stringify(want));
  assert.equal(Object.keys(registry.getState().knownThreads).length, MAX_REMEMBERED_THREADS);
  assert.equal(registry.getState().knownThreads.new, undefined);
});

// ---------------------------------------------------------------------------
// Remote commits: deferral, rebasing and adoption
// ---------------------------------------------------------------------------

test("rebasePersistedIntent matches the hook's copy", () => {
  const cases = [
    [{ a: 1 }, { a: 1 }, { a: 2 }],
    [{ a: 1, b: 2 }, { a: 1 }, { a: 5, b: 2, c: 3 }],
    [["a"], ["a", "b"], ["x"]],
    [[{ id: "a", v: 1 }], [{ id: "b", v: 2 }, { id: "a", v: 1 }], [{ id: "a", v: 9 }, { id: "c", v: 3 }]],
    [{ t: { permission: "ask", model: "m" } }, { t: { model: "m" } }, { t: { permission: "full", model: "n" }, u: {} }],
    [null, { a: 1 }, { b: 2 }],
  ];
  for (const [base, next, adopted] of cases) {
    assert.equal(JSON.stringify(rebasePersistedIntent(base, next, adopted)), JSON.stringify(hookRebasePersistedIntent(base, next, adopted)));
  }
});

test("withoutHostPreference matches the host module", () => {
  const current = { a: { permission: "ask", serviceTier: "fast", model: "m" }, b: { permission: "full" } };
  for (const id of ["a", "b", "missing"]) for (const key of ["permission", "serviceTier"]) {
    assert.equal(JSON.stringify(withoutHostPreference(current, id, key)), JSON.stringify(hostWithoutHostPreference(current, id, key)));
  }
});

test("a persisted write during a remote commit waits and rebases over the adopted value", () => {
  const rec = recording({ [K.pinnedThreads]: ["a"] });
  const registry = createThreadRegistry({ persistence: rec.persistence });
  rec.fence(K.pinnedThreads);
  registry.togglePinned("b"); // value update: ["a", "b"]
  assert.equal(rec.writes.length, 0);
  rec.adopt(K.pinnedThreads, ["c", "a"]);
  // Same rebase the hook applies to a value captured before adoption.
  const want = hookRebasePersistedIntent(["a"], ["a", "b"], ["c", "a"]);
  assert.deepEqual(registry.getState().pinnedThreads, want);
  assert.equal(lastWrite(rec, K.pinnedThreads), JSON.stringify(want));

  // A value update on a record merges only what it changed into the adopted record.
  const prefs = recording({ [K.threadExecutionPreferences]: { a: { permission: "ask" } } });
  const prefsRegistry = createThreadRegistry({ persistence: prefs.persistence });
  prefs.fence(K.threadExecutionPreferences);
  prefsRegistry.update("threadExecutionPreferences", { a: {} });
  const adopted = { a: { permission: "full", model: "n" }, b: {} };
  prefs.adopt(K.threadExecutionPreferences, adopted);
  const rebased = hookRebasePersistedIntent({ a: { permission: "ask" } }, { a: {} }, adopted);
  assert.deepEqual(rebased, { a: { model: "n" }, b: {} });
  assert.equal(lastWrite(prefs, K.threadExecutionPreferences), JSON.stringify(rebased));

  rec.fence(K.threadModels);
  registry.setThreadModel("a", "m1"); // functional update reruns on the adopted value
  rec.adopt(K.threadModels, { b: "remote" });
  assert.equal(lastWrite(rec, K.threadModels), JSON.stringify({ b: "remote", a: "m1" }));
});

test("direct keys are never deferred, as in App", () => {
  const rec = recording({ [K.threadProjects]: {} });
  const registry = createThreadRegistry({ persistence: rec.persistence });
  rec.fence(K.threadProjects);
  registry.bindThreadToProject("a", "/p");
  assert.equal(lastWrite(rec, K.threadProjects), JSON.stringify({ a: "/p" }));
});

test("adoption covers every registry key; direct keys take only objects", () => {
  const rec = recording();
  const registry = createThreadRegistry({ persistence: rec.persistence });
  assert.deepEqual(rec.adopterKeys(), Object.values(K).sort());
  rec.adopt(K.knownThreads, null);
  rec.adopt(K.threadProjects, "nope");
  assert.deepEqual(registry.getState().knownThreads, {});
  assert.deepEqual(registry.getState().threadProjects, {});
  rec.adopt(K.knownThreads, { r: thread("r") });
  rec.adopt(K.threadProjects, { r: "/remote" });
  rec.adopt(K.threadReasoning, { r: { reasoningEffort: "ultra", ultra: true } }); // not re-sanitized, as in the hook
  assert.deepEqual(registry.getState().knownThreads, { r: thread("r") });
  assert.deepEqual(registry.getState().threadProjects, { r: "/remote" });
  assert.deepEqual(registry.getState().threadReasoning, { r: { reasoningEffort: "ultra", ultra: true } });
  assert.equal(rec.writes.length, 0, "adoption never writes back");
  registry.dispose();
  assert.deepEqual(rec.adopterKeys(), []);
});

test("real remote commits reach the registry through subscribeRemoteStateAdoption", async () => {
  seed({ [K.pinnedThreads]: ["a"], [K.knownThreads]: { a: thread("a") } });
  const registry = createThreadRegistry();
  let during;
  await withRemoteStateCommit([K.pinnedThreads, K.knownThreads], async (adopt) => {
    registry.togglePinned("local"); // deferred until the commit settles
    during = readStoredRaw(K.pinnedThreads);
    adopt(K.pinnedThreads, ["a", "remote"]);
    adopt(K.knownThreads, { a: thread("a"), b: thread("b") });
  });
  assert.equal(during, JSON.stringify(["a"]));
  assert.deepEqual(Object.keys(registry.getState().knownThreads), ["a", "b"]);
  const want = hookRebasePersistedIntent(["a"], ["a", "local"], ["a", "remote"]);
  assert.deepEqual(registry.getState().pinnedThreads, want);
  assert.equal(readStoredRaw(K.pinnedThreads), JSON.stringify(want));
  registry.dispose();
});

// ---------------------------------------------------------------------------
// Registry source
// ---------------------------------------------------------------------------

test("rows are newest first, skip archived threads and keep unchanged identities", () => {
  const rec = recording({
    [K.knownThreads]: { a: thread("a", { updatedAt: 1 }), b: thread("b", { updatedAt: 3, modelProvider: "claude", parentThreadId: "a" }), c: thread("c", { updatedAt: 2 }) },
    [K.threadProjects]: { a: "/bound" }, [K.threadWorktrees]: { c: { threadId: "c", path: "/wt/c", status: "removed" } },
    [K.pinnedThreads]: ["c"], [K.archivedThreads]: [{ id: "b", label: "B", path: "/w", archivedAt: 1 }],
  });
  const live = { a: { status: "running", unread: true } };
  const registry = createThreadRegistry({ persistence: rec.persistence, liveRowState: (id) => live[id] });
  const first = registry.rows();
  assert.deepEqual(first.map((row) => row.thread.id), ["c", "a"]);
  assert.deepEqual({ ...first[1], thread: undefined }, { thread: undefined, projectPath: "/bound", provider: "openai", status: "running", archived: false, pinned: false, unread: true, waiting: false });
  assert.equal(first[0].worktreePath, "/wt/c"); // same rule as executionPathForThread
  assert.equal(first[0].pinned, true);

  const changes = [];
  const stop = registry.subscribe((change) => changes.push(change));
  registry.setThreadModel("a", "m"); // not a row field
  assert.deepEqual(changes, []);
  assert.equal(registry.rows()[1], first[1]);

  registry.togglePinned("a");
  assert.deepEqual(changes.map((c) => [c.type, c.thread?.thread.id]), [["thread.upserted", "a"]]);
  assert.equal(changes[0].thread.pinned, true);

  changes.length = 0;
  live.a = { status: "completed" };
  registry.refreshRows();
  assert.deepEqual(changes.map((c) => [c.type, c.thread.status]), [["thread.upserted", "completed"]]);

  changes.length = 0;
  registry.archive(registry.getState().knownThreads.a, "A", 5);
  registry.forgetThread("a");
  registry.forgetThread("c");
  registry.rememberThread(thread("d", { updatedAt: 9 }));
  assert.deepEqual(changes.map((c) => c.type === "thread.removed" ? [c.type, c.threadId, c.reason] : [c.type, c.thread.thread.id]), [
    ["thread.removed", "a", "archived"],
    ["thread.removed", "c", "deleted"],
    ["thread.upserted", "d"],
  ]);
  stop();
  changes.length = 0;
  registry.rememberThread(thread("e"));
  assert.deepEqual(changes, []);
});

test("pruned rows are reported as unavailable", () => {
  const index = {};
  for (let i = 0; i < MAX_REMEMBERED_THREADS; i += 1) index[`t${i}`] = thread(`t${i}`, { updatedAt: i + 10 });
  const registry = createThreadRegistry({ persistence: recording({ [K.knownThreads]: index }).persistence });
  const changes = [];
  registry.subscribe((change) => changes.push(change));
  registry.rememberThread(thread("newest", { updatedAt: 10_000 }));
  assert.deepEqual(changes.map((c) => c.type === "thread.removed" ? [c.threadId, c.reason] : c.thread.thread.id), [["t0", "unavailable"], "newest"]);
});

test("the registry never touches active-thread or pull request state", () => {
  const registry = createThreadRegistry({ persistence: recording().persistence });
  assert.equal("activeThreadId" in registry.getState(), false);
  assert.equal(Object.values(K).includes("kiwi.threadPullRequests"), false);
});
