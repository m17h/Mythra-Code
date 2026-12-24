// The scripted fake provider (M1.6): a full ProviderAdapter whose "provider" is a Node child
// process playing a FakeScript over real stdio, or with `local` the same player without one. The engine's kill-and-reopen tests (M1.9) and the
// adapter contract suite run against it.
import type { AuthSource } from "@mythra/protocol";
import {
  type OpenOptions,
  type ProviderAdapter,
  ProviderError,
  type ProviderModel,
  type ProviderSession,
} from "../adapter.ts";
import type { AdapterCapabilities } from "../capabilities.ts";
import type { ProcessSpec } from "../process/spawn.ts";
import { builtScript } from "./built.ts";
import { needsProcess, startLocal } from "./local.ts";
import { type ControlFrame, FakeParser } from "./parser.ts";
import type { FakeScript } from "./script.ts";
import { FakeSession } from "./session.ts";

const FAKE_CHILD_PATH = builtScript(new URL("./child.ts", import.meta.url));

export interface FakeAdapterOptions {
  script: FakeScript;
  models?: ProviderModel[];
  /** How long close() waits for a graceful exit before killing. Default 2 s. */
  closeGraceMs?: number;
  /** Bound on waiting for the child's first frame. Default 10 s. */
  openTimeoutMs?: number;
  /** How long stdout may stay open after exit (PLATFORM-001 bound). Default 2 s. */
  drainMs?: number;
  /** Plays the script beside the test, without a process, unless the script needs one. */
  local?: boolean;
}

function fakeCapabilities(script: FakeScript): AdapterCapabilities {
  const steer = script.caps?.steer ?? true;
  return {
    steer: { supported: steer, midTurnSafe: steer && (script.caps?.midTurnSafe ?? true) },
    interrupt: true,
    resume: script.caps?.resume ?? true,
    approvals: true,
    questions: true,
    ...(script.caps?.mythraAsk ? { mythraAsk: true } : {}),
    images: script.caps?.images ?? false,
    permissionModes: script.permissionModes ?? [
      { id: "ask", label: "Ask", level: "ask" },
      { id: "full", label: "Full access", level: "full" },
    ],
    efforts: null,
    nativeSubagents: true,
    mcp: { supported: true, injection: "sessionOption" },
    skills: "native",
    instructions: { injection: "systemPromptAppend" },
  };
}

export function createFakeAdapter(options: FakeAdapterOptions): ProviderAdapter {
  const { script } = options;
  const auth = (): AuthSource => {
    const label = script.session?.authLabel ?? "Fake subscription";
    return {
      billing: script.session?.billing ?? "subscription",
      label,
      fingerprint: `fake:${label}`,
    };
  };

  const start = async (resume: string | null, o: OpenOptions): Promise<ProviderSession> => {
    const parser = new FakeParser();
    let session: FakeSession | null = null;
    const spec: ProcessSpec = {
      command: process.execPath,
      args: ["--disable-warning=ExperimentalWarning", FAKE_CHILD_PATH],
      cwd: o.cwd,
      env: o.env,
      onStderr: (text) => session?.onStderr(text),
      ...(options.drainMs === undefined ? {} : { drainMs: options.drainMs }),
    };
    const proc = options.local && !needsProcess(script) ? startLocal(spec) : o.launcher.spawn(spec);
    session = new FakeSession({
      proc,
      parser,
      recorder: o.recorder ?? null,
      onSessionEvent: o.onSessionEvent,
      closeGraceMs: options.closeGraceMs ?? 2_000,
      steerSupported: fakeCapabilities(script).steer.supported,
      backgroundWork: script.caps?.backgroundWork === true,
      sessionGrants: o.sessionGrants,
    });
    const s = session;
    const pump = (async () => {
      for await (const line of proc.lines) s.onLine(line);
      const exit = await proc.exited;
      s.onExit(exit.code, exit.signal);
      return exit;
    })();

    const first = s.waitControl();
    // The script travels over stdin: a bounded write like any other.
    s.writeInit({ op: "init", script, resume }).catch(() => {});
    const timeoutMs = options.openTimeoutMs ?? 10_000;
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      first,
      pump.then((exit) => ({ k: "exited" as const, exit })),
      new Promise<{ k: "timeout" }>((r) => {
        timer = setTimeout(() => r({ k: "timeout" }), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    if (outcome.k === "ready") {
      const billing = outcome.billing as AuthSource["billing"];
      const label = outcome.authLabel;
      s.init = {
        sessionId: outcome.sessionId,
        model: outcome.model,
        version: outcome.version,
        auth: { billing, label, fingerprint: `fake:${label}` },
        capabilities: fakeCapabilities(script),
      };
      return s;
    }
    await s.close();
    throw openError(outcome, proc.stderrTail());
  };

  return {
    id: "fake",
    displayName: "Fake provider",
    detect: async () => ({
      status: "ready",
      version: script.session?.version ?? "fake-1.0.0",
      binaryPath: process.execPath,
      auth: auth(),
    }),
    models: async () =>
      options.models ?? [
        { id: script.session?.model ?? "fake-model", label: "Fake model", default: true },
      ],
    capabilities: () => fakeCapabilities(script),
    open: (o) => start(null, o),
    resume: (sessionId, o) => start(sessionId, o),
  };
}

function openError(
  outcome: ControlFrame | { k: "exited"; exit: { code: number | null } } | { k: "timeout" },
  stderr: string,
): ProviderError {
  switch (outcome.k) {
    case "openFailed":
      return new ProviderError(
        outcome.code === "billingAmbiguous" ? "billingAmbiguous" : "signedOut",
        outcome.message,
      );
    case "resumeFailed":
      return new ProviderError("resumeFailed", outcome.message);
    case "exited":
      return new ProviderError(
        "closed",
        `the provider exited before it was ready (code ${outcome.exit.code}): ${stderr.trim()}`,
      );
    case "timeout":
      return new ProviderError("startTimeout", "the provider did not report ready in time");
    default:
      return new ProviderError("protocol", `unexpected first frame ${outcome.k}`);
  }
}
