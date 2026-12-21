// The adapter contract suite: behaviour every adapter must show, whatever provider is behind it.
// An adapter's test file passes Vitest's `describe`/`it` plus a harness that opens sessions whose
// provider (a subprocess fake or a replayed recording) plays a named scenario:
//
//   import { describe, it } from "vitest";
//   runContractSuite({ name: "codex", open, resume }, { describe, it });
//
// The suite takes the test functions as arguments so this package never imports Vitest at runtime.
import assert from "node:assert/strict";
import { isProviderError, type ProviderSession } from "../adapter.ts";
import { AdapterCapabilities } from "../capabilities.ts";
import { assistantText, TurnReader, turnStreamProblems } from "./reader.ts";

/**
 * What the provider must do on the session's first send (each scenario gets a fresh session):
 * - `stream`: start reply, non-empty assistant text, a usage event (unless the harness says the
 *   provider reports none), then `completed`.
 * - `slow`: start reply, then completes on its own after at least 300 ms.
 * - `longTool`: start reply and a `tool.started`, then nothing until interrupted.
 * - `approval`: one approval request offering an `allow` option; completes once allowed.
 * - `question`: one question request; completes once answered.
 * - `crash`: the provider process dies after the start reply.
 * - `usageLimit`: the turn fails with error kind `usageLimit`.
 * - `resume`: every turn completes; the session can be resumed by id in a new process.
 * - `steer`: start reply, then waits for a steer and completes after it (if steer is supported).
 */
export type ContractScenario =
  | "stream"
  | "slow"
  | "longTool"
  | "approval"
  | "question"
  | "crash"
  | "usageLimit"
  | "resume"
  | "steer";

export interface ContractHarness {
  name: string;
  open(scenario: ContractScenario): Promise<ProviderSession>;
  /** Resumes a `resume`-scenario session by its provider session id, in a new process. */
  resume(sessionId: string): Promise<ProviderSession>;
  /** Deadline for each wait. Default 10 s. */
  timeoutMs?: number;
  /**
   * False for a provider that reports no token usage at all (a registered quirk): the stream test
   * then doesn't ask for a usage event. Default true.
   */
  reportsUsage?: boolean;
}

/** The slice of Vitest (or node:test) the suite needs. */
export interface TestApi {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => Promise<void>, timeoutMs?: number): void;
}

export function runContractSuite(h: ContractHarness, t: TestApi): void {
  const wait = h.timeoutMs ?? 10_000;
  const run = (
    name: string,
    scenario: ContractScenario,
    body: (s: ProviderSession) => Promise<void>,
  ) =>
    t.it(
      name,
      async () => {
        const s = await h.open(scenario);
        try {
          await body(s);
        } finally {
          await s.close();
        }
      },
      wait * 4,
    );
  const finish = async (r: TurnReader) => {
    const events = await r.finish(wait);
    assert.deepEqual(turnStreamProblems(events), [], "turn stream invariants");
    return r.terminal();
  };

  t.describe(`provider contract: ${h.name}`, () => {
    run("start: the session reports its init before any content", "stream", async (s) => {
      assert.ok(s.init.sessionId, "a provider session id");
      assert.ok(s.init.version, "the running version");
      assert.ok(["subscription", "apiKey", "cloud", "unknown"].includes(s.init.auth.billing));
      AdapterCapabilities.parse(s.init.capabilities);
    });

    run("stream: text and usage stream, then the turn completes", "stream", async (s) => {
      const r = new TurnReader(s.send({ text: "Say hello." }));
      const end = await finish(r);
      assert.equal(end.status, "completed");
      assert.ok(
        r.events.some((e) => e.type === "turn.started"),
        "a start reply",
      );
      assert.notEqual(assistantText(r.events), "", "assistant text");
      if (h.reportsUsage !== false) {
        assert.ok(
          r.events.some((e) => e.type === "usage"),
          "a usage event",
        );
      }
    });

    run("early Stop: an interrupt right after send still ends the turn", "slow", async (s) => {
      const r = new TurnReader(s.send({ text: "Take your time." }));
      await s.interrupt();
      const end = await finish(r);
      assert.ok(end.status === "interrupted" || end.status === "completed", `ended ${end.status}`);
    });

    run("Stop mid-tool: interrupting a running tool ends the turn", "longTool", async (s) => {
      const r = new TurnReader(s.send({ text: "Run the long command." }));
      await r.waitFor("tool.started", wait);
      await s.interrupt();
      const end = await finish(r);
      assert.equal(end.status, "interrupted");
    });

    run("approval: answered once, then the turn continues", "approval", async (s) => {
      const r = new TurnReader(s.send({ text: "Do the risky thing." }));
      const req = await r.waitFor("request.opened", wait, (e) => e.prompt.kind === "approval");
      const allow = req.options.find((o) => o.kind === "allow");
      assert.ok(allow, "an allow option");
      await assert.rejects(
        s.respond("no-such-request", { kind: "approval", optionId: allow.id }),
        (e) => isProviderError(e, "unknownRequest"),
      );
      await s.respond(req.requestId, { kind: "approval", optionId: allow.id });
      await assert.rejects(
        s.respond(req.requestId, { kind: "approval", optionId: allow.id }),
        (e) => isProviderError(e, "alreadyAnswered"),
      );
      assert.equal((await finish(r)).status, "completed");
    });

    run(
      "question: the answer reaches the provider and the turn completes",
      "question",
      async (s) => {
        const r = new TurnReader(s.send({ text: "Ask me something." }));
        const req = await r.waitFor("request.opened", wait, (e) => e.prompt.kind === "question");
        assert.equal(req.prompt.kind, "question");
        const q = req.prompt.kind === "question" ? req.prompt.questions[0] : undefined;
        assert.ok(q, "at least one question");
        await s.respond(req.requestId, {
          kind: "question",
          answers: [
            { questionId: q.id, optionIds: q.options?.[0] ? [q.options[0].id] : [], text: "yes" },
          ],
        });
        assert.equal((await finish(r)).status, "completed");
      },
    );

    run(
      "crash: a dying process fails the turn as a crash and closes the session",
      "crash",
      async (s) => {
        const r = new TurnReader(s.send({ text: "Crash." }));
        const end = await finish(r);
        assert.equal(end.status, "failed");
        assert.equal(end.error?.kind, "crash");
        assert.throws(
          () => s.send({ text: "Again." }),
          (e) => isProviderError(e, "closed"),
        );
      },
    );

    run("usage limit: classified as usageLimit", "usageLimit", async (s) => {
      const end = await finish(new TurnReader(s.send({ text: "One more." })));
      assert.equal(end.status, "failed");
      assert.equal(end.error?.kind, "usageLimit");
    });

    t.it(
      "resume: a closed session continues in a new process",
      async () => {
        const first = await h.open("resume");
        let id: string;
        try {
          assert.equal(
            (await finish(new TurnReader(first.send({ text: "Remember 7." })))).status,
            "completed",
          );
          id = first.init.sessionId;
        } finally {
          await first.close();
        }
        const again = await h.resume(id);
        try {
          assert.equal(again.init.sessionId, id);
          assert.equal(
            (await finish(new TurnReader(again.send({ text: "What was it?" })))).status,
            "completed",
          );
        } finally {
          await again.close();
        }
      },
      wait * 6,
    );

    run("steer: delivered into the running turn when supported", "steer", async (s) => {
      if (!s.init.capabilities.steer.supported) {
        const res = s.steer
          ? await s.steer({ text: "x" })
          : { accepted: false as const, reason: "unsupported" as const };
        assert.equal(res.accepted, false);
        return;
      }
      assert.ok(s.steer, "steer() exists when the capability says so");
      const r = new TurnReader(s.send({ text: "Wait for my note." }));
      await r.waitFor("turn.started", wait);
      const res = await s.steer({ text: "Here is the note." });
      assert.equal(res.accepted, true);
      if (res.accepted) await r.waitFor("steer.accepted", wait, (e) => e.steerId === res.steerId);
      assert.equal((await finish(r)).status, "completed");
    });

    run("result during a turn: never interleaved; steered or sent after", "slow", async (s) => {
      const r = new TurnReader(s.send({ text: "Work a while." }));
      await r.waitFor("turn.started", wait);
      const result = {
        text: "<mythra_delegated_results>…</mythra_delegated_results>",
        origin: "engine" as const,
      };
      assert.throws(
        () => s.send(result),
        (e) => isProviderError(e, "busy"),
        "a second send is refused",
      );
      let delivered = false;
      if (s.init.capabilities.steer.midTurnSafe && s.steer) {
        const res = await s.steer(result);
        delivered = res.accepted;
      }
      assert.equal((await finish(r)).status, "completed");
      if (!delivered) {
        const next = await finish(new TurnReader(s.send(result)));
        assert.equal(next.status, "completed");
      }
    });
  });
}
