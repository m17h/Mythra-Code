// The engine's feature ports: checks, the basic Receipt and the Find run command, second opinions,
// Run, the user terminal, voice, the provider keys, usage and spending limits, Agent Relay, the
// project agent config and generated thread titles.
// `createFeaturePorts(deps)` returns one port object that serves all of them (plus a small one
// for receipts); compose passes it to `createEngine({ features })`. Live Run sessions, terminals,
// checks, finds and reviews are counted by `activeWork()` on that port, for idle exit.
import path from "node:path";
import type { engine } from "@mythra/core";
import type { Env, Spawner } from "@mythra/exec";
import { createGit, type Git } from "@mythra/git";
import type {
  ProjectId,
  ProviderId,
  ThreadId,
  TopicRef,
  UsageHistoryQuery,
  UsageQuery,
} from "@mythra/protocol";
import { PRICING_TABLE, type PricingTable } from "@mythra/usage";
import { AccountSignIns, type SignInOptions } from "./account-signin.ts";
import { AgentConfigFeature } from "./agent-config.ts";
import { Attached, unsupported } from "./base.ts";
import { ChecksFeature } from "./checks-port.ts";
import { type GitHubDeps, GitHubFeature } from "./github.ts";
import { HostActions } from "./host-actions.ts";
import { hostPlatform, type Launcher, nodeLauncher } from "./host-open.ts";
import { Outputs } from "./outputs.ts";
import { type ProgramUpdatesDeps, ProgramUpdatesFeature } from "./program-updates.ts";
import { ProviderKeys, type ProviderKeysDeps } from "./provider-keys.ts";
import { RelayFeature, type RelayFeatureOptions } from "./relay.ts";
import { RunSessions } from "./run.ts";
import { SecondOpinions } from "./second-opinion.ts";
import { type TerminalOptions, Terminals } from "./terminal.ts";
import { TitleWriter } from "./titles.ts";
import { ToolOutputs } from "./tool-outputs.ts";
import { UsageFeature } from "./usage.ts";
import { UsageHistoryFeature, type UsageHistoryOptions } from "./usage-history.ts";
import { type VoiceDeps, VoiceFeature } from "./voice.ts";
import { WorktreeSetups } from "./worktree-setup.ts";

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
  /** The keys Claude and Codex can bill, one keychain entry each (none: no key commands for them). */
  providerKeys?: ProviderKeysDeps | undefined;
  /** Mythra's sign-in to GitHub (decisions/0017). Off when absent, so tests never reach GitHub. */
  github?: GitHubDeps | undefined;
  /**
   * Updating Claude Code and Codex (Settings › Updates). Off when absent, so tests never look at
   * the installed ones or ask the network.
   */
  programUpdates?: ProgramUpdatesDeps | undefined;
  relay?: Omit<RelayFeatureOptions, "disabledSkills"> | undefined;
  /** The user's time zone for daily and monthly budgets (default: the system's). */
  timeZone?: string | undefined;
  /** Prices for cost estimates, limits and title models (default: the bundled table). */
  pricing?: (() => PricingTable) | undefined;
  /** Git for check runs' snapshots and second opinions (default: the `git` on PATH). */
  git?: Git | undefined;
  /** The Find run command's model turn time limit (default 90 s). */
  findTimeoutMs?: number | undefined;
  /** A worktree setup command's time limit (default 15 minutes). */
  worktreeSetupTimeoutMs?: number | undefined;
  /** Where second opinions read their copies (default: beside `dataDir`, never inside it). */
  reviewsDir?: string | undefined;
  /** A generated title call's time limit (default 30 s). */
  titleTimeoutMs?: number | undefined;
  /** Starts the browser or editor for `host.open*` (default: a detached child, no shell). */
  launcher?: Launcher | undefined;
  /**
   * The usage history (decisions/0012): reads the provider programs' own logs. Off when absent,
   * so tests never read the real ones; the app and `pnpm dev:ui --real-usage` turn it on.
   */
  usageHistory?: UsageHistoryOptions | undefined;
  /** Signing extra Claude and Codex accounts in (M3.38): compose's `accountChanged`. */
  accounts?: Pick<SignInOptions, "changed"> | undefined;
}

type Port = engine.ChecksPort &
  engine.UsagePort &
  engine.RelayPort &
  engine.TitlesPort &
  engine.FeaturePorts["agentConfig"];

export function createFeaturePorts(deps: FeatureDeps): Partial<engine.FeaturePorts> {
  const a = new Attached();
  const git = deps.git ?? createGit();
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
  const signIns = new AccountSignIns(a, outputs, {
    ...(deps.terminal?.loadPty ? { loadPty: deps.terminal.loadPty } : {}),
    ...deps.accounts,
  });
  const usage = new UsageFeature(a, deps.timeZone, deps.pricing);
  const usageHistory = deps.usageHistory
    ? new UsageHistoryFeature(
        a,
        deps.usageHistory,
        deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        deps.pricing,
      )
    : null;
  // OpenRouter's key is the dictation key: when it changes, no other key's credits stay shown.
  const voice = new VoiceFeature(a, {
    ...deps.voice,
    keyChanged: async () => {
      await deps.voice.keyChanged?.();
      usage.keyChanged();
    },
  });
  const github = deps.github ? new GitHubFeature(a, git, deps.github) : null;
  const updates = deps.programUpdates
    ? new ProgramUpdatesFeature(a, deps.spawner, deps.programUpdates)
    : null;
  const keys = new ProviderKeys(a, deps.providerKeys ?? { backends: {} });
  const agentConfig = new AgentConfigFeature(a, deps.relay?.env);
  const relay = new RelayFeature(a, {
    ...deps.relay,
    disabledSkills: async (projectId) =>
      (await agentConfig.resolved(projectId)).effective.skills.disabled,
  });
  const treesDir = path.join(deps.dataDir, "trees");
  const reviewsDir = deps.reviewsDir ?? `${deps.dataDir}-reviews`;
  const checks = new ChecksFeature(a, outputs, {
    spawner: deps.spawner,
    git,
    env: deps.env,
    scratchDir: path.join(deps.dataDir, "run-find"),
    treesDir,
    setupTimeoutMs: deps.worktreeSetupTimeoutMs,
    budgetReached: (billing) => usage.reachedBudgetId({ billing, threadId: null }) !== null,
    usageRecorded: () => usage.usageRecorded(),
    findTimeoutMs: deps.findTimeoutMs,
  });
  const reviews = new SecondOpinions(a, {
    git,
    copiesDir: reviewsDir,
    usage,
    pricing: deps.pricing ?? (() => PRICING_TABLE),
  });

  const titles = new TitleWriter(a, {
    scratchDir: path.join(deps.dataDir, "titles"),
    budgetReached: (billing) => usage.reachedBudgetId({ billing, threadId: null }) !== null,
    usageRecorded: () => usage.usageRecorded(),
    ...(deps.titleTimeoutMs === undefined ? {} : { timeoutMs: deps.titleTimeoutMs }),
    ...(deps.pricing ? { pricing: deps.pricing } : {}),
  });

  const hostActions = new HostActions(a, {
    launcher: deps.launcher ?? nodeLauncher,
    platform: hostPlatform(),
  });
  const toolOutputs = new ToolOutputs(a, outputs);
  const setups = new WorktreeSetups(a, outputs, {
    spawner: deps.spawner,
    env: deps.env,
    timeoutMs: deps.worktreeSetupTimeoutMs,
  });

  const port: Port = {
    agents: agentConfig.agents,

    async prepare(call) {
      if (call.method === "voice.transcribe") return voice.prepare(call);
      if (call.method === "relay.syncNow") return relay.prepare();
      if (ChecksFeature.handles(call.method)) return checks.prepare(call);
      return undefined;
    },

    async command(call, tx) {
      const m = call.method;
      if (m === "runConfig.set") return run.setConfig(call, tx);
      if (m === "runSession.start") return run.start(call, tx);
      if (m === "runSession.stop") return run.stop(call, tx);
      if (m === "runSession.restart") return run.restart(call, tx);
      if (m === "terminal.open") return terminals.open(call, tx);
      if (m === "accounts.signIn") return signIns.start(call, tx);
      if (
        m === "terminal.close" &&
        signIns.owns((call.args as { terminalId: string }).terminalId)
      ) {
        return signIns.close(call, tx);
      }
      if (m === "terminal.close") return terminals.close(call, tx);
      if (keys.owns(call)) return keys.command(call, tx);
      if (m.startsWith("voice.") || VoiceFeature.ownsKey(m)) return voice.command(call, tx);
      if (m === "limits.set") return usage.setLimits(call, tx);
      if (m === "usage.refreshCredits") return usage.refreshCredits(tx);
      if (m === "usage.refreshLimits") return usage.refreshLimits(tx);
      if (m === "relay.syncNow") return relay.syncNowCommand(call, tx);
      if (
        m.startsWith("instructions.") ||
        m.startsWith("projectConfig.") ||
        m.startsWith("presets.")
      ) {
        return agentConfig.command(call, tx);
      }
      if (ChecksFeature.handles(m)) return checks.command(call, tx);
      if (m.startsWith("review.")) return reviews.command(call, tx);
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
        case "attempt.totals":
          return usage.attemptTotals(p.taskId as string);
        case "usage.history":
          if (!usageHistory) throw unsupported(method);
          return usageHistory.query(params as UsageHistoryQuery);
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
        case "titles.models":
          return titles.models();
        default: {
          const answer = checks.query(method, p);
          if (!answer) throw unsupported(method);
          return answer;
        }
      }
    },

    stream(method, params) {
      if (method === "terminal.input" || method === "terminal.resize") {
        const id = (params as { terminalId?: string }).terminalId;
        if (signIns.owns(id)) signIns.stream(method, params);
        else terminals.stream(method, params);
      }
    },

    async topic(ref: TopicRef) {
      if (ref.topic === "output") {
        const id = ref.outputId as string;
        return { snapshot: await outputs.snapshot(id), interest: outputs.routes(id) };
      }
      if (ref.topic === "usage") {
        const read = await usage.topic();
        if (!usageHistory) return read;
        const snapshot = read.snapshot as Record<string, unknown>;
        return { ...read, snapshot: { ...snapshot, history: usageHistory.status() } };
      }
      if (ref.topic === "relay") return relay.topic();
      throw unsupported(`the ${ref.topic} topic`);
    },

    async attach(host) {
      a.set(host);
      await run.recover();
      await terminals.recover();
      await checks.recover();
      await reviews.recover();
      await toolOutputs.recover();
      await usage.attach();
      await usageHistory?.attach();
      await relay.attach();
    },

    async close() {
      relay.close();
      usage.close();
      usageHistory?.close();
      // Ending the processes may still write their final status; then nothing more is written.
      await Promise.all([
        run.close(),
        terminals.dispose(),
        signIns.dispose(),
        github?.close(),
        updates?.close(),
        checks.close(),
        reviews.close(),
        setups.close(),
        titles.close(),
        toolOutputs.close(),
      ]);
      await outputs.flush();
      await a.lane.idle();
      a.close();
    },

    activeWork: () =>
      run.activeWork() +
      terminals.activeWork() +
      signIns.activeWork() +
      (github?.activeWork() ?? 0) +
      (updates?.activeWork() ?? 0) +
      checks.activeWork() +
      reviews.activeWork() +
      setups.activeWork() +
      titles.activeWork(),
    turnChanged: (e) => titles.turnChanged(e),
    turnEnded: (e) => checks.checksTurnEnded(e),
    supersede: (e) => checks.supersede(e),
    landChecks: (e) => checks.landChecks(e),
    copiesDirs: [treesDir, reviewsDir],
    checkFor: (e, tx) => checks.defs.checkFor(e, tx),
    releaseCheck: (checkId, tx) => checks.defs.release(checkId, tx),

    reachedBudgetId: (turn) => usage.reachedBudgetId(turn),
    usageRecorded: () => usage.usageRecorded(),
    providerTurnEnded: (e) => {
      usage.providerTurnEnded(e.provider, e.account);
      usageHistory?.providerTurnEnded();
    },
    providersChanged: () => usage.providersChanged(),
    accountAtLimit: (provider, account) => usage.accountAtLimit(provider, account),
    sessionContext: (req) => relay.sessionContext(req),
  };

  // Core calls each port's `turnEnded`; the Receipt's is its own so the two hooks stay apart.
  const receipts: engine.FeaturePort & engine.TurnEndHooks = {
    query: (method, params) =>
      checks.query(method, params as Record<string, unknown>) ??
      Promise.reject(unsupported(method)),
    turnEnded: (e) => checks.receiptTurnEnded(e),
  };

  return {
    // `runConfig.*` routes to the checks port: `set` is Run's, `find` and `dismissSuggestion` checks'.
    checks: port,
    receipts,
    reviews: port,
    runSessions: port,
    terminal: port,
    accounts: port,
    voice: port,
    usage: port,
    ...(usageHistory ? { usageHistory: port } : {}),
    ...(github
      ? {
          github: {
            command: (call, tx) => github.command(call, tx),
            topic: () => github.topic(),
            identity: () => github.identity(),
            makeRepository: (e) => github.makeRepository(e),
          },
        }
      : {}),
    ...(updates
      ? {
          programUpdates: {
            command: (call, tx) => updates.command(call, tx),
            query: (method, params) => updates.query(method, params),
            topic: () => updates.topic(),
          },
        }
      : {}),
    relay: port,
    agentConfig: port,
    titles: port,
    // Core answers `checkout.remove` itself (M2.4).
    host: {
      // `host.openUrl`, `host.openInEditor` and `host.reveal`; other `host.*` and `blob.*` stay unsupported.
      async prepare(call) {
        return HostActions.handles(call.method) ? hostActions.prepare(call) : undefined;
      },
      async command(call) {
        if (HostActions.handles(call.method)) return hostActions.command(call);
        throw unsupported(call.method);
      },
      startWorktreeSetup: (req) => setups.start(req),
      startToolOutput: (req) => toolOutputs.start(req),
      appendToolOutput: (id, data) => toolOutputs.append(id, data),
      endToolOutput: (id) => toolOutputs.end(id),
    },
  };
}
