// A command re-sent with the same cmd.id while the first attempt is still running (the client's
// resend after DISCONNECTED) joins that attempt: the slow upstream runs once and both callers get
// the same answer. Found in M3.10: a resend mid-transcription started a second, billed transcription.
import { randomUUID } from "node:crypto";
import type { engine } from "@mythra/core";
import type { CommandName } from "@mythra/protocol";
import type { SyncReport } from "@mythra/relay";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, principal, until } from "./test-harness.ts";

let h: FeatureHarness;

afterEach(async () => {
  await h?.close();
});

interface Reply<T> {
  duplicate: boolean;
  result: T;
}

function sender(method: CommandName, id: string) {
  return (args: unknown) => h.engine.dispatch(principal, { method, params: { cmd: { id }, args } });
}

function gate(): { open: () => void; wait: Promise<void> } {
  let open!: () => void;
  const wait = new Promise<void>((r) => {
    open = r;
  });
  return { open, wait };
}

function result<T>(r: engine.DispatchReply): Reply<T> {
  if (!r.ok) throw new Error(`${r.error.message} (${JSON.stringify(r.error.data)})`);
  return r.result as Reply<T>;
}

describe("a resend of a command still in flight", () => {
  it("voice.transcribe calls the upstream once and both callers get the text", async () => {
    h = await FeatureHarness.start();
    await h.ok("voice.setKey", { provider: "openai", key: "sk-test-inflight" });
    const slow = gate();
    h.respond = async () => {
      await slow.wait;
      return Response.json({ text: "hello there" });
    };
    const clip = {
      audioBase64: Buffer.from("RIFF fake audio").toString("base64"),
      mime: "audio/wav",
      durationMs: 1200,
    };
    const send = sender("voice.transcribe", randomUUID());

    const first = send(clip);
    await until(() => h.upstream.length === 1);
    const second = send(clip);
    // The same id for another clip is still a reused id, in flight or not.
    const reused = send({ ...clip, durationMs: 900 });
    slow.open();
    const refused = await reused;
    expect(refused.ok === false && refused.error.data.code).toBe("COMMAND_ID_REUSED");
    const a = result<{ text: string }>(await first);
    const b = result<{ text: string }>(await second);

    expect(h.upstream).toHaveLength(1);
    expect(a).toMatchObject({ duplicate: false, result: { text: "hello there" } });
    expect(b).toMatchObject({ duplicate: true, result: { text: "hello there" } });
    // Once it settled, the receipt answers, still without a second transcription.
    expect(result(await send(clip))).toMatchObject({ duplicate: true, result: a.result });
    expect(h.upstream).toHaveLength(1);
  });

  it("voice.transcribe shares the first attempt's refusal, and the receipt keeps it", async () => {
    h = await FeatureHarness.start();
    await h.ok("voice.setKey", { provider: "openai", key: "sk-test-inflight" });
    const slow = gate();
    h.respond = async () => {
      await slow.wait;
      return Response.json({ error: { message: "overloaded" } }, { status: 503 });
    };
    const clip = { audioBase64: "UklGRg==", mime: "audio/wav", durationMs: 800 };
    const send = sender("voice.transcribe", randomUUID());

    const first = send(clip);
    await until(() => h.upstream.length === 1);
    const second = send(clip);
    slow.open();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok === false && a.error.data.code).toBe("UPSTREAM_FAILED");
    expect(b).toEqual(a);

    // UPSTREAM_FAILED is a decision (a rejected receipt), so a later resend gets it again.
    h.respond = () => Response.json({ text: "second try" });
    expect(await send(clip)).toEqual(a);
    expect(h.upstream).toHaveLength(1);
  });

  it("relay.syncNow runs Relay's helper once and both callers get its report", async () => {
    h = await FeatureHarness.start();
    // The helper is the slow step (`prepare`); stand in for it and count the runs.
    const port = h.features.relay as engine.FeaturePort;
    const prepare = port.prepare?.bind(port);
    const slow = gate();
    let runs = 0;
    port.prepare = async (call) => {
      if (call.method !== "relay.syncNow") return prepare?.(call);
      runs++;
      await slow.wait;
      const report: SyncReport = {
        ran: true,
        ok: true,
        script: "sync.ps1",
        durationMs: 5,
        report: "synced 3 skills",
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
      };
      return report;
    };
    const send = sender("relay.syncNow", randomUUID());

    const first = send({});
    await until(() => runs === 1);
    const second = send({});
    slow.open();
    const a = result(await first);
    const b = result(await second);

    expect(runs).toBe(1);
    expect(a).toMatchObject({
      duplicate: false,
      result: { exitCode: 0, report: "synced 3 skills" },
    });
    expect(b).toEqual({ ...a, duplicate: true });
  });
});
