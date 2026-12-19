// The engine's feature ports: Run, the user terminal, voice, usage and spending limits, Agent Relay
// and the project agent config. `createFeaturePorts(deps)` returns one port object that serves all
// of them; compose passes it to `createEngine({ features })`. Checks and Run-find are not here yet
// and answer CAPABILITY_UNSUPPORTED (see PROGRESS.md).
import type { engine } from "@mythra/core";
import type { Env, Spawner } from "@mythra/exec";
import type { ProjectId, ProviderId, ThreadId, TopicRef, UsageQuery } from "@mythra/protocol";
import { AgentConfigFeature } from "./agent-config.ts";
import { Attached, unsupported } from "./base.ts";
import { Outputs } from "./outputs.ts";
import { RelayFeature, type RelayFeatureOptions } from "./relay.ts";
import { RunSessions } from "./run.ts";
import { type TerminalOptions, Terminals } from "./terminal.ts";
import { UsageFeature } from "./usage.ts";
import { type VoiceDeps, VoiceFeature } from "./voice.ts";

export interface FeatureDeps {
  /** The engine's data folder; output spill files go under `outputs/`. */
  dataDir: string;
  /** Starts Run commands. The app passes mythra-spawn's Job Object spawner (Stop kills the tree). */
  spawner: Spawner;
  /** The base environment for Run commands and terminals (default: the engine's own). */
  env?: Env | undefined;
  /** How long Stop waits after a polite stop before it kills the tree. */
  stopGraceMs?: number | undefined;
  terminal?: TerminalOptions | undefined;
  /** The app passes `keyringBackend()`; tests `memoryBackend()`. */
  voice: VoiceDeps;
  relay?: Omit<RelayFeatureOptions, "disabledSkills"> | undefined;
  /** The user's time zone for daily and monthly budgets (default: the system's). */
  timeZone?: string | undefined;
}

type Port = engine.FeaturePort & engine.UsagePort & engine.RelayPort;

export function createFeaturePorts(deps: FeatureDeps): Partial<engine.FeaturePorts> {
  const a = new Attached();
  const outputs = new Outputs(a, deps.dataDir);
  const run = new RunSessions(a, outputs, {
    spawner: deps.spawner,
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.stopGraceMs === undefined ? {} : { stopGraceMs: deps.stopGraceMs }),
  });
  const terminals = new Terminals(a, outputs, {
    ...(deps.env ? { env: deps.env } : {}),
    ...deps.terminal,
  });
  const voice = new VoiceFeature(a, deps.voice);
  const usage = new UsageFeature(a, deps.timeZone);
  const agentConfig = new AgentConfigFeature(a, deps.relay?.env);
  const relay = new RelayFeature(a, {
    ...deps.relay,
    disabledSkills: async (projectId) =>
      (await agentConfig.resolved(projectId)).effective.skills.disabled,
  });

  const port: Port = {
    async prepare(call) {
      if (call.method === "voice.transcribe") return voice.prepare(call);
      if (call.method === "relay.syncNow") return relay.prepare();
      return undefined;
    },

    async command(call, tx) {
      const m = call.method;
      if (m === "runConfig.set") return run.setConfig(call, tx);
      if (m === "runSession.start") return run.start(call, tx);
      if (m === "runSession.stop") return run.stop(call, tx);
      if (m === "runSession.restart") return run.restart(call, tx);
      if (m === "terminal.open") return terminals.open(call, tx);
      if (m === "terminal.close") return terminals.close(call, tx);
      if (m.startsWith("voice.")) return voice.command(call);
      if (m === "limits.set") return usage.setLimits(call, tx);
      if (m === "relay.syncNow") return relay.syncNowCommand(call, tx);
      if (
        m.startsWith("instructions.") ||
        m.startsWith("projectConfig.") ||
        m.startsWith("presets.")
      ) {
        return agentConfig.command(call, tx);
      }
      throw unsupported(m);
    },

    async query(method, params) {
      const p = params as Record<string, unknown>;
      switch (method) {
        case "output.read":
          return outputs.read(p.outputId as string, p.offset as number, p.length as number);
        case "voice.status":
          return voice.status();
        case "usage.query":
          return usage.query(params as UsageQuery);
        case "relay.preview":
          return relay.preview(
            params as
              | { threadId: ThreadId }
              | { projectId: ProjectId; provider: ProviderId; isolated?: boolean },
          );
        case "instructions.overview":
          return agentConfig.overview(p.projectId as ProjectId);
        case "instructions.read":
          return agentConfig.read(p.projectId as ProjectId, p.path as string);
        case "projectConfig.get":
          return agentConfig.get(p.projectId as ProjectId);
        case "presets.list":
          return agentConfig.listPresets();
        default:
          throw unsupported(method);
      }
    },

    stream(method, params) {
      if (method === "terminal.input" || method === "terminal.resize") {
        terminals.stream(method, params);
      }
    },

    async topic(ref: TopicRef) {
      if (ref.topic === "output") {
        const id = ref.outputId as string;
        return { snapshot: await outputs.snapshot(id), interest: outputs.routes(id) };
      }
      if (ref.topic === "usage") return usage.topic();
      if (ref.topic === "relay") return relay.topic();
      throw unsupported(`the ${ref.topic} topic`);
    },

    async attach(host) {
      a.set(host);
      await run.recover();
      await terminals.recover();
      await usage.attach();
      await relay.attach();
    },

    async close() {
      relay.close();
      usage.close();
      // Ending the processes may still write their final status; then nothing more is written.
      await Promise.all([run.close(), terminals.dispose()]);
      await outputs.flush();
      await a.lane.idle();
      a.close();
    },

    reachedBudgetId: (turn) => usage.reachedBudgetId(turn),
    usageRecorded: () => usage.usageRecorded(),
    sessionContext: (req) => relay.sessionContext(req),
  };

  return {
    // `runConfig.*` routes to the checks port; the Run feature owns it until checks land.
    checks: port,
    runSessions: port,
    terminal: port,
    voice: port,
    usage: port,
    relay: port,
    agentConfig: port,
  };
}
