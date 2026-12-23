// M1.9 (PC) kill-and-reopen, live: the engine PID this script spawned is terminated mid-turn,
// mid-approval and mid-Run, then started again on the same home. Checks lifecycle.md §10.4: nothing
// replayed, requests expired, Run sessions lost, no process left from the recorded trees, the same
// client reconnects and resnapshots, and the draft survives.
import { descendants, type ProcInfo, until, untilGone } from "../testing/engine-process.ts";
import { CLAUDE, itemsOf, requestsOf, state, summarize, turnOf } from "./drive.ts";
import { type Ctx, check, newThread, outputText, RUN_CMD, untilToolRunning } from "./steps.ts";

/** Kills the engine, proves every recorded process is gone, restarts and waits for the resnapshot. */
async function killAndReopen(x: Ctx, tree: ProcInfo[], threadId: string): Promise<void> {
  const oldPid = x.engine.pid;
  x.log(
    `kill: engine ${oldPid} with ${tree.length} descendants: ${tree.map((p) => `${p.pid}:${p.name}`).join(" ")}`,
  );
  await x.engine.kill();
  const orphans = await untilGone(tree, 15_000);
  check(
    orphans.length === 0,
    `no orphans after the kill (${orphans.map((p) => `${p.pid}:${p.name}`).join(" ")})`,
  );
  await until(() => state(x.c).connection.phase !== "ready", 10_000, "the client to notice");
  const t0 = Date.now();
  await x.restart();
  // The same client reconnected; its thread topic must be live again (resnapshot).
  await until(
    () => {
      const topic = [...state(x.c).topics.entries()].find(([k]) => k.includes(threadId))?.[1] as
        | { phase?: string }
        | undefined;
      return topic?.phase === "live";
    },
    15_000,
    "the thread topic to resnapshot",
  );
  x.log(`kill: engine ${x.engine.pid} up and resnapshotted in ${Date.now() - t0} ms`);
}

function turnsOf(x: Ctx, threadId: string) {
  return [...state(x.c).entities.turn.values()].filter((t) => t.threadId === threadId);
}

export async function killMidTurn(x: Ctx): Promise<void> {
  const full = { ...CLAUDE, permissionMode: "bypassPermissions" };
  const r = await newThread(
    x,
    full,
    "Use the Bash tool to run this command and wait for it: ping -n 40 127.0.0.1",
    "kill mid-turn",
  );
  const tree = await untilToolRunning(x, r.threadId, r.turnId);
  await x.c.call("draft.set", {
    threadId: r.threadId,
    text: "a draft that must survive",
    attachments: [],
  });
  const q = (
    await x.c.call("turn.send", {
      threadId: r.threadId,
      input: { text: "Reply with exactly: AFTER-RESTART" },
    })
  ).result as { queueEntryId?: string };
  check(q.queueEntryId, "the second send is queued");
  await killAndReopen(x, tree, r.threadId);

  const t = turnOf(x.c, r.turnId);
  x.log(
    `kill-turn: turn ${t?.status}/${t?.endReason} delivery ${t?.delivery}\n${summarize(x.c, r.threadId)}`,
  );
  check(
    t?.status === "interrupted" && t.endReason === "engineLost",
    "the running turn is interrupted (engineLost)",
  );
  check(
    !itemsOf(x.c, r.threadId).some(
      (i) => i.type === "tool" && (i as { status: string }).status === "running",
    ),
    "no tool item left running",
  );
  const entry = state(x.c).entities.queueEntry.get(q.queueEntryId);
  const thread = state(x.c).entities.thread.get(r.threadId);
  x.log(
    `kill-turn: queue entry ${entry?.state}/${(entry?.hold as { reason?: string })?.reason}, thread ${thread?.activity} hold ${JSON.stringify(thread?.hold)}`,
  );
  check(entry?.state === "held", "the queued message is held, not dispatched");
  check(turnsOf(x, r.threadId).length === 1, "nothing was replayed (still one turn)");
  const draft = state(x.c).entities.draft.get(r.threadId);
  check(
    draft?.text === "a draft that must survive",
    `the draft survived (got ${JSON.stringify(draft?.text)})`,
  );

  // Releasing the hold is the user's explicit choice; the session resumes and the message runs.
  await x.c.call("queue.release", { queueEntryId: q.queueEntryId, rebind: true });
  const next = await until(
    () => turnsOf(x, r.threadId).find((u) => u.id !== r.turnId),
    30_000,
    "the released entry to dispatch",
  );
  const done = await until(
    () => {
      const u = turnOf(x.c, next.id);
      return u && ["completed", "failed", "interrupted", "unresolved"].includes(String(u.status))
        ? u
        : null;
    },
    180_000,
    "the released turn to end",
  );
  x.log(`kill-turn: released turn ${done.status}/${done.delivery}`);
  check(done.status === "completed", "the released turn completed after the restart");
}

export async function killMidApproval(x: Ctx): Promise<void> {
  const r = await newThread(
    x,
    CLAUDE,
    `Use the Bash tool to run exactly: node -e "console.log('smoke-ok')"`,
    "kill mid-approval",
  );
  const req = await until(
    () => requestsOf(x.c, r.threadId).find((q) => q.state === "open"),
    120_000,
    "an approval",
  );
  const tree = descendants(x.engine.pid);
  await killAndReopen(x, tree, r.threadId);
  // The thread snapshot carries only open and claimed requests, so an expired one leaves the store.
  const after = state(x.c).entities.request.get(req.id);
  const t = turnOf(x.c, r.turnId);
  x.log(
    `kill-approval: request ${after?.state ?? "gone from the snapshot"}, turn ${t?.status}/${t?.endReason}`,
  );
  check(after?.state !== "open", "the request isn't open any more");
  check(t?.status === "interrupted", "the turn is interrupted");
  const answer = await x.c
    .call(
      "request.answer",
      { requestId: req.id, answer: { kind: "approval", optionId: "allow" } },
      { expectRev: Number(req.rev) },
    )
    .then(
      () => "accepted",
      (e: Error & { code?: string }) => e.code ?? e.message,
    );
  x.log(`kill-approval: late answer → ${answer}`);
  check(answer === "REQUEST_EXPIRED", "a late answer is refused as expired");
}

export async function killMidRun(x: Ctx): Promise<void> {
  const r = await newThread(x, CLAUDE, "Reply with exactly: ok", "kill mid-run");
  await until(
    () => ["completed", "failed"].includes(String(turnOf(x.c, r.turnId)?.status)),
    120_000,
    "the turn",
  );
  const save = [{ name: "App", run: RUN_CMD, beforeEachRun: null }];
  await x.c.call("runConfig.edit", { projectId: x.projectId, save });
  const s = (await x.c.call("runSession.start", { threadId: r.threadId })).result as {
    runSessionId: string;
    outputId: string;
  };
  x.c.subscribe("output", { outputId: s.outputId });
  await until(() => /tick/.test(outputText(x.c, s.outputId)), 20_000, "Run output");
  const tree = descendants(x.engine.pid);
  await killAndReopen(x, tree, r.threadId);
  const after = await until(
    () => state(x.c).entities.runSession.get(s.runSessionId),
    10_000,
    "the Run session",
  );
  x.log(`kill-run: session ${after.status}`);
  check(after.status === "lost", `the Run session is lost (got ${after.status})`);
}
