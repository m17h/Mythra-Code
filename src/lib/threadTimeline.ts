import { displayedUserMessage } from "./userMessageEcho";
import type { Activity, ChatMessage, ThreadItem, Turn } from "../types";
import { compactionActivity, compactionState } from "./contextCompaction";
import { nativeSubAgentPresentation } from "./nativeSubAgentActivity";
import { codexInputSkillUsage } from "./skillUsage";

export interface ThreadTimelineSnapshot {
  messages: ChatMessage[];
  activities: Activity[];
}

export interface ThreadTimelineOptions {
  /** The app-server transport is shared by multiple providers. Callers must
   * opt OpenAI threads in so OpenRouter and LM Studio remain unchanged. */
  includeContextCompaction?: boolean;
}

/** Native agent-message phase is evidence of terminal answer text. A plan is
 * always interim work; providers without a phase remain unknown. */
export function agentMessagePhase(item: ThreadItem): ChatMessage["phase"] {
  if (item.type === "plan") return "commentary";
  if (item.type !== "agentMessage") return undefined;
  if (item.phase === "commentary") return "commentary";
  if (item.phase === "final_answer") return "final";
  return undefined;
}

function userText(item: ThreadItem): string {
  return (item.content ?? [])
    .filter((content): content is { type: string; text?: string } => typeof content !== "string" && content.type === "text")
    .map((content) => content.text ?? "")
    .join("\n");
}

function userImageAttachments(item: ThreadItem): ChatMessage["attachments"] {
  const images = (item.content ?? []).flatMap((content) => {
    if (typeof content === "string" || content.type !== "localImage" || !content.path) return [];
    const name = content.name || content.path.replaceAll("\\", "/").split("/").at(-1) || "Attached image";
    return [{ path: content.path, name, kind: "image" as const }];
  });
  return images.length ? images : undefined;
}

function activityFromItem(
  item: ThreadItem,
  id: string,
  timelineOrder: number,
  turnId: string,
  turnStatus: Turn["status"],
  options: ThreadTimelineOptions,
): Activity | null {
  if (item.type === "commandExecution") {
    return { id, kind: "command", title: item.command ?? "Run command", detail: item.aggregatedOutput ?? item.cwd, status: item.status, timelineOrder, turnId, turnStatus };
  }
  if (item.type === "fileChange") {
    return { id, kind: "file", workType: "files", title: `${item.changes?.length ?? 0} file change${item.changes?.length === 1 ? "" : "s"}`, detail: fileChangePaths(item.changes), itemCount: item.changes?.length, ...fileChangeEvidence(item.changes), status: item.status, timelineOrder, turnId, turnStatus };
  }
  if (item.type === "webSearch") {
    // History does not record the web-search item lifecycle. A live turn alone
    // cannot prove an earlier search is still running after a reload.
    return { id, kind: "command", workType: "research", title: "Web Search", detail: item.query,
      status: item.status ?? (turnStatus === "completed" ? "completed" : undefined), timelineOrder, turnId, turnStatus };
  }
  if (item.type === "contextCompaction") {
    if (!options.includeContextCompaction) return null;
    // A persisted boundary without a status records a completed compaction.
    // Explicit lifecycle states must remain truthful: history can also be
    // loaded while a turn is running, or after it stopped mid-compaction.
    const state = compactionState(item.status);
    const status = state === "active"
      ? turnStatus === "inProgress" ? "inProgress" : turnStatus === "failed" || turnStatus === "interrupted" ? "failed" : "completed"
      : state === "incomplete" ? "failed" : "completed";
    return {
      ...compactionActivity({ id, provider: "openai", status }),
      timelineOrder,
      turnId,
      turnStatus,
    };
  }
  if (item.type === "reasoning") {
    const content = (item.content ?? []).filter((entry): entry is string => typeof entry === "string").join("\n\n").trim();
    const summary = (item.summary ?? []).join("\n\n").trim();
    const detail = content || summary;
    if (detail) return { id, kind: "reasoning", title: "Model thinking", detail, status: "completed", timelineOrder, turnId, turnStatus };
  }
  if (item.type === "collabAgentToolCall") {
    const childIds = [...new Set([...(item.receiverThreadIds ?? []), ...Object.keys(item.agentsStates ?? {})])];
    const titles: Record<string, string> = {
      spawnAgent: `Spawn sub-agent${item.receiverThreadIds?.length === 1 ? "" : "s"}`,
      sendInput: "Send input to sub-agent",
      resumeAgent: "Resume sub-agent",
      wait: "Wait for sub-agents",
      closeAgent: "Close sub-agent",
      sendMessage: "Message sub-agent",
      followupTask: "Continue sub-agent task",
      interruptAgent: "Stop sub-agent",
      listAgents: "List sub-agents",
    };
    const actions = {
      spawnAgent: "spawn",
      sendInput: "sendInput",
      resumeAgent: "resume",
      wait: "wait",
      closeAgent: "close",
      sendMessage: "sendInput",
      followupTask: "resume",
      interruptAgent: "close",
      listAgents: "status",
    } as const;
    return {
      id,
      kind: "agent",
      title: titles[item.tool ?? ""] ?? "Sub-agent activity",
      detail: item.prompt ?? undefined,
      status: item.status,
      agent: {
        action: item.tool ? actions[item.tool] : "status",
        provider: "openai",
        task: item.prompt ?? undefined,
        count: childIds.length,
        threadIds: childIds,
      },
      timelineOrder,
      turnId,
      turnStatus,
    };
  }
  if (item.type === "subAgentActivity") {
    return { id, ...nativeSubAgentPresentation(item), timelineOrder, turnId, turnStatus };
  }
  return null;
}

export function timelineFromTurns(turns: Turn[] = [], options: ThreadTimelineOptions = {}): ThreadTimelineSnapshot {
  const messages: ChatMessage[] = [];
  const activities: Activity[] = [];
  let timelineOrder = 0;

  for (const turn of turns) {
    const turnStatus = turn.status ?? "completed";
    turn.items.forEach((item, itemIndex) => {
      const order = ++timelineOrder;
      const id = item.id ?? `${turn.id}-${itemIndex}`;
      if (item.type === "userMessage") {
        const skillUsage = codexInputSkillUsage(item);
        messages.push({
          id,
          role: "user",
          ...displayedUserMessage(userText(item)),
          attachments: userImageAttachments(item),
          ...(skillUsage.length ? { skillUsage } : {}),
          timelineOrder: order,
          turnId: turn.id,
          turnStatus,
        });
        return;
      }
      if (item.type === "agentMessage" || item.type === "plan") {
        const phase = agentMessagePhase(item);
        messages.push({ id, role: "assistant", text: item.text ?? "", questions: item.questions ?? undefined,
          ...(phase ? { phase } : {}), timelineOrder: order, turnId: turn.id, turnStatus });
        return;
      }
      const activity = activityFromItem(item, id, order, turn.id, turnStatus, options);
      if (activity) activities.push(activity);
    });
  }

  return { messages, activities };
}

/** Paths of a Codex file-change item, one per line (undefined when none are named). */
/** Codex file changes carry their unified diff; keep a bounded copy for the transcript. */
export function fileChangeEvidence(changes: unknown[] | undefined): { tool: { name: string; patches: Array<{ path: string; diff: string; kind?: "delete" }>; truncated?: boolean } } | undefined {
  let budget = 48_000;
  let truncated = false;
  const patches: Array<{ path: string; diff: string; kind?: "delete" }> = [];
  for (const change of (changes ?? []).slice(0, 40)) {
    if (!change || typeof change !== "object") continue;
    const { path, diff, kind } = change as { path?: unknown; diff?: unknown; kind?: unknown };
    // Codex names the change kind as a string or as { type }.
    const type = typeof kind === "string" ? kind : kind && typeof kind === "object" ? (kind as { type?: unknown }).type : undefined;
    if (typeof path !== "string" || typeof diff !== "string" || !diff) continue;
    const kept = diff.slice(0, Math.max(0, budget));
    budget -= kept.length;
    if (kept.length < diff.length) truncated = true;
    patches.push({ path, diff: kept, ...(type === "delete" ? { kind: "delete" as const } : {}) });
  }
  return patches.length ? { tool: { name: "apply_patch", patches, ...(truncated ? { truncated } : {}) } } : undefined;
}

export function fileChangePaths(changes: unknown[] | undefined): string | undefined {
  const paths = (changes ?? []).map((change) => change && typeof change === "object" && typeof (change as { path?: unknown }).path === "string"
    ? (change as { path: string }).path : "").filter(Boolean);
  return paths.length ? paths.join("\n") : undefined;
}
