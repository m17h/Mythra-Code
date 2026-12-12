import { connectProjectTools, type AppToolsHostSources } from "./projectTools";
import type { ClaudeEventContext } from "../claudeEvents";
import type { CursorEventContext } from "../cursorEvents";
import { createChildAgentOrchestrator, type ChildAgentPorts } from "./childAgents";
import type { EngineHost } from "./host";
import { createProviderIntake, type CodexIntakeContext } from "./providerIntake";
import { createCheckpointService } from "./checkpoints";
import { waitForProviderRecovery } from "./providerRecovery";
import { isClaudeThread, isCursorThread } from "../threadProvider";
import { createCodexRuntime } from "./codexRuntime";
import { createMobileCompanion } from "./mobileCompanion";
import { createTurnEffects } from "./turnEffects";
import { createAutomationStore } from "./automationStore";
import { createScheduler } from "./scheduler";
import { createThreadHealth, latestCodexTurn, terminalTurnStatus, type ThreadHealthContext } from "./threadHealth";
import { createTranscriptSaves, type TranscriptSavePorts } from "./transcriptSaves";
import { createTurnRunner, type TurnRunnerPorts } from "./turnRunner";
import { getThreadRegistry } from "./threadRegistry";
import { createParentExecution } from "./parentExecution";
import { createWorkspaces } from "./workspaces";
import { createWorkflowEngine } from "./workflowEngine";

interface SessionPorts extends Omit<TurnRunnerPorts, "host" | "getProjects" | "getChatWorkspace" | "getAppSettings" | "getQueueState" | "waitForRecovery">, Pick<ChildAgentPorts, "listen" | "retireSpawns"> {
  host: EngineHost;
}

function input<T>(name: string) {
  let value: T | undefined;
  return {
    update(next: T) { value = next; },
    read() {
      if (!value) throw new Error(`Publish ${name} before starting the engine.`);
      return value;
    },
  };
}

/** One lifetime for intake, provider commands, child work, reconciliation and
 * automatic starts. The host publishes committed context before starting.
 * There is no selected-thread or visible-window lifetime here. */
export function createWorkspaceSession(ports: SessionPorts) {
  const threads = getThreadRegistry();
  const workspaces = createWorkspaces(ports.host, threads);
  const parentExecution = createParentExecution(workspaces, threads);
  const codex = input<CodexIntakeContext>("Codex context");
  const claude = input<ClaudeEventContext>("Claude context");
  const cursor = input<CursorEventContext>("Cursor context");
  const tools = input<AppToolsHostSources>("project tool context");
  const health = input<ThreadHealthContext>("thread health context");
  const transcriptPorts = input<TranscriptSavePorts>("transcript context");
  const transcripts = createTranscriptSaves(transcriptPorts.read);
  const intake = createProviderIntake({ host: ports.host, codex: codex.read, claude: claude.read, cursor: cursor.read });
  const reconciliation = createThreadHealth(health.read);
  const checkpoints = createCheckpointService({
    confirm: ports.confirmSharedFolder,
    waitForProviderRecovery: (provider, id) => waitForProviderRecovery(provider, id, true),
    waitForCodexRecovery: intake.waitForCodexRecovery,
  });
  const codexRuntime = createCodexRuntime(ports.host, (id, turn) =>
    checkpoints.commands.finalizeRunCheckpoint(id, turn, "interrupted"));
  const mobile = createMobileCompanion(ports.host);
  const turnEffects = createTurnEffects({
    finalizeRunCheckpoint: checkpoints.commands.finalizeRunCheckpoint,
    flushTranscript: transcripts.flush,
  });
  const runner = createTurnRunner({
    ...ports,
    getProjects: workspaces.getProjects,
    getChatWorkspace: workspaces.getChatWorkspace,
    getAppSettings: workspaces.getSettings,
    getQueueState() {
      const { threadSubagentSettings, childAgentPolicies } = workspaces.getSnapshot();
      return { threads: threads.getState(), threadSubagentSettings, childAgentPolicies };
    },
    async waitForRecovery(threadId) {
      const thread = health.read().threadFor(threadId);
      if (isClaudeThread(thread)) return waitForProviderRecovery("claude", threadId, true);
      if (isCursorThread(thread)) return waitForProviderRecovery("cursor", threadId, true);
      return intake.waitForCodexRecovery(threadId);
    },
  });
  const children = createChildAgentOrchestrator({ ...ports, latestCodexTurn, terminalTurnStatus });
  const scheduler = createScheduler(workspaces);
  const workflows = createWorkflowEngine(workspaces);
  const automations = createAutomationStore(workspaces, workflows.restoreHistory);

  let active: { release: () => void } | undefined;
  function start() {
    if (active) throw new Error("The workspace engine already has an owner.");
    codex.read();
    claude.read();
    cursor.read();
    health.read();
    transcriptPorts.read();
    tools.read();
    const stops: Array<() => void> = [];
    const owner = {
      release() {
        if (active !== owner) return;
        active = undefined;
        // Stop admission first. Leave event intake available until every
        // consumer has detached, even if a cleanup throws.
        while (stops.length) {
          try { stops.pop()!(); } catch (reason) { console.error("Engine detach failed", reason); }
        }
      },
    };
    active = owner;
    try {
      // Drain pending writes after intake detaches. A remount reuses the
      // same queue, including any writes that have already reached SQLite.
      stops.push(workspaces.start((message) => codex.read().onError(message)));
      stops.push(automations.start());
      stops.push(automations.subscribe(() => {
        scheduler.refreshPlans();
        workflows.refreshPlans();
      }));
      stops.push(transcripts.checkpoint);
      stops.push(intake.dispose);
      void intake.start();
      stops.push(checkpoints.start());
      stops.push(mobile.dispose);
      stops.push(connectProjectTools(tools.read));
      stops.push(runner.start());
      stops.push(children.start());
      stops.push(reconciliation.dispose);
      reconciliation.start();
      stops.push(workflows.start());
      stops.push(scheduler.start());
    } catch (reason) {
      owner.release();
      throw reason;
    }
    return owner.release;
  }

  return { start, workspaces, automations, parentExecution, runner, children, scheduler, workflows, transcripts, checkpoints, mobile, turnEffects, codexRuntime,
    updateTranscripts: transcriptPorts.update,
    updateCodex: (value: CodexIntakeContext) => codex.update({ ...value, ...codexRuntime.intake }),
    updateClaude: claude.update, updateCursor: cursor.update,
    updateHealth: health.update, updateTools: tools.update, deliverClaude: intake.deliverClaude };
}
