// Findings and Request changes (M4.5; lifecycle.md §9.5) through a real engine and a temp Git
// repository. Each test is a way the user's review could get lost: a note left on the wrong lines, or
// dropped, once the attempt goes on; one a crash left behind; words sent to the agent that the user
// didn't see, or sent twice. They share one attempt and run in order: starting over costs seconds.
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AttemptTotals,
  Finding,
  RequestChangesPreview,
  SnapshotOf,
  ThreadSnapshot,
} from "@mythra/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { FeatureHarness, principal, until } from "./test-harness.ts";

let h: FeatureHarness;
afterAll(async () => {
  await h?.close();
});

const BASE = `import { add, round } from "./math.js";

export function total(lines) {
  audit(lines);
  return lines.map(net).reduce(add, 0);
}

export function net(line) {
  return line.price * line.count;
}

export const CURRENCY = "EUR";
`;
const ROUNDS_EACH = "  return lines.map(net).map(round).reduce(add, 0);";
/** Rounds every line, drops the audit and adds a tax. */
const SECOND = `import { add, round } from "./math.js";

export function total(lines) {
${ROUNDS_EACH}
}

export function net(line) {
  return line.price * line.count;
}

export function tax(lines) {
  return total(lines) * 0.2;
}

export const CURRENCY = "EUR";
`;
const THIRD = `// Money is in whole cents.\n${SECOND.replace(
  ROUNDS_EACH,
  "  return round(lines.map(net).reduce(add, 0));",
)}`;
const FOURTH = `// Money is in whole cents.\n${SECOND.replace(ROUNDS_EACH, `  audit(lines);\n${ROUNDS_EACH}`)}`;

describe("an attempt's findings", () => {
  let threadId: string;
  let taskId: string;
  const ids: Record<string, string> = {};

  const thread = async () =>
    (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
  const findings = async () =>
    ((await h.engine.snapshot("task", { taskId })).snapshot as SnapshotOf<"task">).findings ?? [];
  const receiptId = async () => (await thread()).latestReceipt?.id;
  /** A run with these files at its end, and its Receipt. */
  const run = async (files: Record<string, string | null>) => {
    for (const [name, text] of Object.entries(files)) {
      if (text === null) rmSync(join(h.projectDir, name));
      else writeFileSync(join(h.projectDir, name), text);
    }
    const before = await receiptId();
    await h.ok("turn.send", { threadId, input: { text: "Go on" } });
    await until(async () => {
      const s = await thread();
      return s.latestReceipt?.id !== before && s.thread.activity === "idle";
    });
    await h.engine.settle();
  };
  /** Each as one line: what's gone is marked, and so is one that isn't on the newest Receipt. */
  const places = async () => {
    const newest = await receiptId();
    return Object.fromEntries(
      (await findings()).map((f) => [
        Object.keys(ids).find((k) => ids[k] === f.id) ?? f.id,
        `${f.path} ${f.side} ${f.startLine}-${f.endLine}${f.outdated ? " outdated" : ""}${
          f.receiptId === newest ? "" : " behind"
        }`,
      ]),
    );
  };
  const add = async (over: Partial<Finding> = {}) => ({
    threadId,
    receiptId: await receiptId(),
    path: "total.js",
    side: "new",
    startLine: 4,
    endLine: 4,
    severity: "blocker",
    body: "Round once, at the end.",
    ...over,
  });
  const code = async (method: Parameters<typeof h.dispatch>[0], args: unknown, expectRev = 0) => {
    const r = await h.dispatch(method, args, { expectRev });
    return r.ok ? "ok" : r.error.data.code;
  };

  it("follow their lines from run to run, and say when they're gone", async () => {
    h = await FeatureHarness.start({ git: true });
    writeFileSync(join(h.projectDir, "total.js"), BASE);
    threadId = (await h.thread(await h.project())).threadId;
    taskId = (await thread()).thread.taskId;
    await run({});
    await run({ "total.js": SECOND });

    const note = async (name: string, over: Partial<Finding> = {}) => {
      ids[name] = String((await h.ok("findings.add", await add(over))).findingId);
    };
    await note("rounding");
    await note("rate", { startLine: 11, endLine: 13, severity: "shouldFix", body: "Why 0.2?" });
    await note("audit", { side: "old", severity: "note", body: "Why is it gone?" });
    expect(await places()).toEqual({
      rounding: "total.js new 4-4",
      rate: "total.js new 11-13",
      audit: "total.js old 4-4",
    });
    // Only lines this diff has, however many are named, and only the user's own word.
    expect(await code("findings.add", await add({ endLine: 2_000_000_000 }))).toBe(
      "INVALID_PARAMS",
    );
    expect(await code("findings.add", await add({ path: "notes.txt" }))).toBe("INVALID_PARAMS");
    expect(await code("findings.add", await add({ side: "old", startLine: 8, endLine: 9 }))).toBe(
      "INVALID_PARAMS",
    );
    const asAgent = await h.engine.dispatch(
      { ...principal, id: "agent:x", kind: "agent" },
      {
        method: "findings.resolve",
        params: { cmd: { id: randomUUID() }, args: { findingId: ids.audit } },
      },
    );
    expect(asAgent.ok ? "ok" : asAgent.error.data.code).toBe("FORBIDDEN");

    // The next run renames the file, adds a line above and rewrites the one that rounds.
    const before = await findings();
    await run({ "total.js": null, "invoice.js": THIRD });
    const followed = {
      rounding: "total.js new 4-4 outdated",
      rate: "invoice.js new 12-14",
      audit: "invoice.js old 4-4",
    };
    expect(await places()).toEqual(followed);
    // One that's gone still says what it was about.
    expect((await findings()).find((f) => f.id === ids.rounding)?.quote).toBe(ROUNDS_EACH);

    // The engine died between that run's Receipt and following it.
    await h.engine.store.transact({
      writes: before.map((f) => ({
        sql: "UPDATE findings SET receipt_id = ?, doc = ? WHERE id = ?",
        params: [f.receiptId ?? null, JSON.stringify(f), f.id],
      })),
    });
    expect((await places()).rate).toBe("total.js new 11-13 behind");
    await h.restart();
    await h.engine.settle();
    expect(await places()).toEqual(followed);

    // A resolved one rests. Lines that come back are found again; the audit isn't removed any more.
    await h.ok("findings.resolve", { findingId: ids.rate });
    await run({ "invoice.js": FOURTH });
    expect(await places()).toEqual({
      rounding: "invoice.js new 6-6",
      rate: "invoice.js new 12-14 behind",
      audit: "invoice.js old 4-4 outdated",
    });
    await h.ok("findings.reopen", { findingId: ids.rate });
    await h.engine.settle();
    expect((await places()).rate).toBe("invoice.js new 13-15");
  });

  it("go back to the agent with what fails, once, in the words the user confirmed", async () => {
    writeFileSync(join(h.projectDir, "check.js"), "process.exit(1);");
    const { task } = (await h.engine.snapshot("task", { taskId })).snapshot as SnapshotOf<"task">;
    await h.ok(
      "criteria.pin",
      { taskId, kind: "command", text: "node check.js" },
      { expectRev: task.rev },
    );
    await h.ok("checks.run", { threadId });
    await h.ok("findings.resolve", { findingId: ids.audit });
    const preview = await until(async () => {
      const p = await h.query<RequestChangesPreview>("attempt.changesPreview", { threadId });
      return p.criteria === 1 ? p : null;
    });
    expect(preview.text).toBe(
      [
        "Please make these changes, then say what you did about each one.",
        "",
        "1. Blocker: `invoice.js`, line 6",
        `   > ${ROUNDS_EACH}`,
        "   Round once, at the end.",
        "",
        "2. Should fix: `invoice.js`, lines 13-15",
        "   > export function tax(lines) {",
        "   >   return total(lines) * 0.2;",
        "   > }",
        "   Why 0.2?",
        "",
        "These checks have to pass too, and they fail on your files as they are now:",
        "- `node check.js` (exit 1)",
      ].join("\n"),
    );
    expect(preview).toMatchObject({ findings: 2, criteria: 1 });

    const before = await thread();
    const { rev } = before.thread;
    const text = `${preview.text}\n\nKeep the tests as they are.`;
    const stranger = [{ kind: "finding", findingId: `fnd_${"0".repeat(26)}` }];
    expect(await code("attempt.requestChanges", { threadId, text, refs: stranger }, rev)).toBe(
      "NOT_FOUND",
    );
    // Two clicks: the second finds the thread moved on.
    const send = () => code("attempt.requestChanges", { threadId, text, refs: preview.refs }, rev);
    expect((await Promise.all([send(), send()])).sort()).toEqual(["REVISION_CONFLICT", "ok"]);
    await until(async () => (await thread()).thread.activity === "idle");
    const { turns } = await thread();
    expect(turns).toHaveLength(before.turns.length + 1);
    expect(turns.at(-1)).toMatchObject({ origin: "requestChanges", input: { text } });
    // Sending isn't settling: they stay open until the user resolves them.
    expect((await findings()).filter((f) => !f.resolvedAt)).toHaveLength(2);
  });

  it("stand beside what the attempt took, its sub-agents' usage included", async () => {
    const child = (await h.thread((await thread()).thread.projectId)).threadId;
    const used = (id: string, thread: string, tokens: number) => ({
      sql: `INSERT INTO usage_records (id, at, day, provider, model, billing, thread_id, input_tokens)
        VALUES (?, ?, '2026-12-21', 'codex', 'fake-model', 'subscription', ?, ?)`,
      params: [id, "2026-12-21T10:00:00.000Z", thread, tokens],
    });
    await h.engine.store.transact({
      writes: [
        {
          sql: "UPDATE threads SET parent_thread_id = ?, root_thread_id = ?, depth = 1 WHERE id = ?",
          params: [threadId, threadId, child],
        },
        used("own", threadId, 1_000),
        used("its", child, 200),
      ],
    });
    const { attempts } = await h.query<{ attempts: AttemptTotals[] }>("attempt.totals", { taskId });
    expect(attempts).toMatchObject([{ threadId, runs: 5, usage: { inputTokens: 1_200 } }]);
    // What it was told after its first message: three more, and the changes just asked for.
    const told = attempts[0]?.instructions?.map((i) => i.text.split("\n")[0]);
    const changes = "Please make these changes, then say what you did about each one.";
    expect(told).toEqual(["Go on", "Go on", "Go on", changes]);
    expect(attempts[0]?.durationMs).toBeGreaterThan(0);
  });
});
