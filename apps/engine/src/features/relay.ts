// Agent Relay and "What this agent sees" (PLAN.md M3.6; protocol.md §5.10). Read-only towards
// Relay: detection, the per-thread preview, and the context the engine adds to a provider session.
// Nothing is cached between turns: every session open re-resolves the folders, so a skill or
// instruction file Relay changed reaches the next turn. The watcher only keeps the `relay` topic's
// status current.
import type { engine } from "@mythra/core";
import type {
  ContextPreview,
  ProjectId,
  ProviderId,
  RelayStatus,
  ThreadId,
} from "@mythra/protocol";
import {
  buildWhatThisAgentSees,
  detectRelay,
  onRelayChange,
  PROVIDERS,
  type Provider,
  type RelayEnv,
  type RelayWatcher,
  type Runner,
  syncNow,
  type WhatThisAgentSees,
} from "@mythra/relay";
import { type Attached, EngineError, loadProject, loadThread, type Tx, workDir } from "./base.ts";
import { relayContext, toPreview } from "./relay-context.ts";

export interface RelayFeatureOptions {
  env?: RelayEnv | undefined;
  /** Runs Relay's helper script; the default spawns a child it owns. */
  run?: Runner | undefined;
  syncTimeoutMs?: number | undefined;
  /** Watch Relay's folders to keep the status current (default true). */
  watch?: boolean | undefined;
  /** Skill names the project's agent config disables (`skills.disabled`). */
  disabledSkills?: ((projectId: ProjectId) => Promise<readonly string[]>) | undefined;
}

interface Target {
  provider: Provider;
  cwd: string;
  isolated: boolean;
  projectId: ProjectId;
}

function isProvider(p: string): p is Provider {
  return (PROVIDERS as readonly string[]).includes(p);
}

/** The agent a provider runs: OpenRouter threads run on Codex (decisions/0010), so they see its. */
function harnessOf(p: string): Provider | null {
  if (p === "openrouter") return "codex";
  return isProvider(p) ? p : null;
}

export class RelayFeature {
  readonly #a: Attached;
  readonly #o: RelayFeatureOptions;
  #watcher: RelayWatcher | null = null;
  #status: RelayStatus | null = null;
  #lastSyncNow: string | null = null;

  constructor(a: Attached, o: RelayFeatureOptions = {}) {
    this.#a = a;
    this.#o = o;
  }

  async attach(): Promise<void> {
    this.#status = await this.#readStatus();
    if (this.#o.watch === false) return;
    this.#watcher = onRelayChange(
      () => {
        this.refresh().catch((err) => this.#a.log("relay status refresh failed", err));
      },
      { env: this.#o.env },
    );
    // Not waited for: the engine is ready without it.
    this.#watcher.ready.catch((err) => this.#a.log("watching Agent Relay failed", err));
  }

  close(): void {
    this.#watcher?.close();
    this.#watcher = null;
  }

  async topic(): Promise<engine.FeatureTopicRead> {
    this.#status ??= await this.#readStatus();
    return { snapshot: { status: this.#status }, interest: ["relay"] };
  }

  /** Re-reads Relay's state and publishes it if it changed. */
  async refresh(): Promise<void> {
    if (this.#a.closed) return;
    const next = await this.#readStatus();
    if (JSON.stringify(next) === JSON.stringify(this.#status)) return;
    this.#status = next;
    await this.#a.write((tx) => {
      tx.change({ op: "upsert", ref: { type: "relayStatus", id: "relay" }, value: next }, [
        "relay",
      ]);
    });
  }

  /** `relay.syncNow` runs Relay's helper before the command enters the lane (it can take a while). */
  prepare(): Promise<unknown> {
    return syncNow({
      ...(this.#o.env ? { env: this.#o.env } : {}),
      ...(this.#o.run ? { run: this.#o.run } : {}),
      ...(this.#o.syncTimeoutMs ? { timeoutMs: this.#o.syncTimeoutMs } : {}),
    });
  }

  async syncNowCommand(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const r = call.prepared as Awaited<ReturnType<typeof syncNow>>;
    if (!r.ran) {
      throw new EngineError("INVALID_STATE", r.message, { details: { state: r.reason } });
    }
    if (r.ok) this.#lastSyncNow = call.at;
    tx.afterCommit(() => this.refresh());
    const tail = r.stderr.trim() ? `\n${r.stderr.trim()}` : "";
    return {
      exitCode: r.exitCode ?? -1,
      report: r.timedOut ? `timed out${tail}` : r.report + tail,
    };
  }

  async preview(
    params:
      | { threadId: ThreadId }
      | { projectId: ProjectId; provider: ProviderId; isolated?: boolean },
  ): Promise<ContextPreview> {
    const t = await this.#target(params);
    const [sees, disabled] = await Promise.all([this.#sees(t), this.#disabled(t.projectId)]);
    return toPreview(sees, await relayContext(sees, disabled));
  }

  /** What the engine adds to a session: injected instruction layers and the skills index. */
  async sessionContext(req: {
    provider: ProviderId;
    cwd: string;
    isolated: boolean;
    projectId: ProjectId;
  }): Promise<engine.SessionContext> {
    const harness = harnessOf(req.provider);
    if (!harness) return { instructions: [], skillRoots: [], digest: "" };
    const t = { ...req, provider: harness };
    const [sees, disabled] = await Promise.all([this.#sees(t), this.#disabled(req.projectId)]);
    const ctx = await relayContext(sees, disabled);
    return {
      instructions: ctx.instructions,
      skillRoots: [],
      digest: ctx.digest,
      layers: ctx.layers,
      skills: ctx.skills,
      injectedBytes: ctx.injectedBytes,
      problems: ctx.problems,
    };
  }

  async #target(
    params:
      | { threadId: ThreadId }
      | { projectId: ProjectId; provider: ProviderId; isolated?: boolean },
  ): Promise<Target> {
    if ("threadId" in params) {
      const ctx = await loadThread(this.#a.store, params.threadId);
      const b = ctx.thread.binding;
      const harness = harnessOf(b.provider);
      if (!harness) throw this.#unknownProvider(b.provider);
      return {
        provider: harness,
        cwd: workDir(ctx),
        isolated: b.isolated,
        projectId: ctx.project.id,
      };
    }
    const project = await loadProject(this.#a.store, params.projectId);
    const harness = harnessOf(params.provider);
    if (!harness) throw this.#unknownProvider(params.provider);
    return {
      provider: harness,
      cwd: project.path,
      isolated: !!params.isolated,
      projectId: project.id,
    };
  }

  #unknownProvider(p: string): engine.EngineError {
    return new EngineError("CAPABILITY_UNSUPPORTED", `${p} has no skills or instructions preview`);
  }

  #sees(t: Target): Promise<WhatThisAgentSees> {
    return buildWhatThisAgentSees(t.provider, t.cwd, { env: this.#o.env, isolated: t.isolated });
  }

  async #disabled(projectId: ProjectId): Promise<Set<string>> {
    const names = (await this.#o.disabledSkills?.(projectId)) ?? [];
    return new Set(names.map((n) => n.toLowerCase()));
  }

  async #readStatus(): Promise<RelayStatus> {
    const d = await detectRelay(this.#o.env ? { env: this.#o.env } : {});
    const errors: string[] = [];
    if (d.configured.settingsFile === "unreadable")
      errors.push("Agent Relay's settings can't be read");
    if (d.library.path && !d.library.valid) {
      errors.push(d.library.reason ?? "Agent Relay's library isn't valid");
    }
    const agents: RelayStatus["agents"] = {};
    for (const a of d.configured.settings?.agents ?? []) {
      if (!isProvider(a.id)) continue;
      agents[a.id] = {
        enabled: a.enabled,
        ...(a.skillsDir ? { skillsDir: a.skillsDir } : {}),
        ...(a.globalFilePath ? { globalFilePath: a.globalFilePath } : {}),
      };
    }
    const known = d.lastKnownSync.at;
    const mine = this.#lastSyncNow;
    const lastSync =
      mine && (!known || Date.parse(mine) >= Date.parse(known))
        ? { at: mine, source: "syncNow" as const }
        : known
          ? { at: known, source: "state.json" as const }
          : null;
    return {
      configured: d.configured.ok,
      helperPresent: d.helper.present,
      deployedSkills: d.deployedSkills.filter((s) => s.status === "linked" || s.status === "copied")
        .length,
      lastSync,
      ...(d.library.path ? { libraryPath: d.library.path } : {}),
      ...(d.library.options ? { defaultInvocation: d.library.options.defaultInvocation } : {}),
      ...(d.library.options ? { manualMode: d.library.options.manualMode } : {}),
      agents,
      errors,
    };
  }
}
