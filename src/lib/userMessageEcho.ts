import type { ChatMessage } from "../types";
import { skillMentionRanges } from "./skillMentions";
import { isSkillDependencyPath, sanitizeMessageSkillDependencies, validSkillDependencyReport } from "./skillDependencies";
import { sanitizeSkillUsage } from "./skillUsage";
import { isParentNoticeText, PARENT_NOTICE_PROVENANCE } from "./parentRun";
import { parseSkillEnvelope } from "./skillEnvelope";

const ATTACHED_CONTEXT_MARKER = "\n\nAttached context:\n";

/** Remove file-reference lines appended by buildTurnInput without eating an
 * unrecognized transport suffix that may contain user-authored text. */
function withoutGeneratedAttachedContext(suffix: string): string {
  if (!suffix.startsWith(ATTACHED_CONTEXT_MARKER)) return suffix;
  const lines = suffix.slice(ATTACHED_CONTEXT_MARKER.length).split("\n");
  let generatedLines = 0;
  while (generatedLines < lines.length && lines[generatedLines].startsWith("@") && lines[generatedLines].length > 1) {
    generatedLines += 1;
  }
  if (generatedLines === 0) return suffix;
  const remainder = lines.slice(generatedLines).join("\n");
  return remainder ? `\n${remainder}` : "";
}

type DisplayedUserMessage = Pick<ChatMessage, "text" | "skillReferences" | "skillsFolder" | "skillDependencies" | "provenance">;

/** Undo Mythra's generated wrappers when displaying provider history, and
 * recover a generated notice's provenance, which provider history cannot carry. */
export function displayedUserMessage(text: string): DisplayedUserMessage {
  const displayed = unwrappedUserMessage(text);
  return isParentNoticeText(displayed.text) ? { ...displayed, provenance: PARENT_NOTICE_PROVENANCE } : displayed;
}

/** Durable provider history can omit renderer metadata. All consumers that
 * distinguish authored text from notices must also recognize the exact format. */
export function isMythraNoticeMessage(message: Pick<ChatMessage, "role" | "text" | "provenance">): boolean {
  return message.role === "user" && (message.provenance === PARENT_NOTICE_PROVENANCE
    || displayedUserMessage(message.text).provenance === PARENT_NOTICE_PROVENANCE);
}

function restoreNoticeProvenance(message: ChatMessage): ChatMessage {
  return message.provenance === undefined && isMythraNoticeMessage(message)
    ? { ...message, provenance: PARENT_NOTICE_PROVENANCE } : message;
}

type SkillSourceCandidate = { name: string; sourcePath: string };

function skillReferencesIn(display: string, candidates: unknown[], allowedPaths?: Set<string | undefined>): NonNullable<ChatMessage["skillReferences"]> {
  const sources = candidates.slice(0, 64)
    .filter((entry: unknown): entry is SkillSourceCandidate => Boolean(entry && typeof entry === "object"
      && (!("kind" in entry) || entry.kind === "skill")
      && "name" in entry && typeof entry.name === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(entry.name)
      && "sourcePath" in entry && isSkillDependencyPath(entry.sourcePath)
      && (!allowedPaths || allowedPaths.has(entry.sourcePath))));
  return skillMentionRanges(display, sources).map(({ start, end, skill }) => ({ start, end, name: skill.name, path: skill.sourcePath }));
}

function unwrappedUserMessage(text: string): DisplayedUserMessage {
  const envelope = parseSkillEnvelope(text);
  if (!envelope || envelope.userMessage === undefined) return { text };
  const display = envelope.userMessage + withoutGeneratedAttachedContext(envelope.suffix);
  const payload = envelope.legacy;
  if (!payload) {
    // Current envelopes carry only what the model reads. Exact references, the
    // folder and the dependency report are message metadata; the delivered
    // skill entries still recover highlights when provider history is all there is.
    return { text: display, skillReferences: skillReferencesIn(display, envelope.skills.flatMap((entry) => entry.kind !== "skill" ? []
      : [entry.name, ...(entry.aliases ?? [])].map((name) => ({ kind: entry.kind, name, sourcePath: entry.sourcePath })))) };
  }
  // Older provider histories embedded the app's metadata in the JSON payload.
  const skillDependencies = validSkillDependencyReport(payload.dependencyReport ?? payload.skillDependencies);
  const hasDependencyMetadata = Object.hasOwn(payload, "dependencyReport") || Object.hasOwn(payload, "skillDependencies");
  const userRootPaths = skillDependencies ? new Set(skillDependencies.roots.filter((root) => root.channel === "user")
    .map((root) => skillDependencies.nodes.find((node) => node.id === root.nodeId)?.path)) : undefined;
  const hasExplicitReferences = Object.hasOwn(payload, "skillReferences");
  const candidates: unknown[] = hasExplicitReferences ? (Array.isArray(payload.skillReferences) ? payload.skillReferences : [])
    : hasDependencyMetadata && !skillDependencies ? [] : payload.skills as unknown[];
  return { text: display, skillReferences: skillReferencesIn(display, candidates, hasExplicitReferences ? undefined : userRootPaths),
    ...(isSkillDependencyPath(payload.skillsFolder) ? { skillsFolder: payload.skillsFolder } : {}),
    ...(skillDependencies ? { skillDependencies } : {}) };
}

export function displayedUserPrompt(text: string): string {
  return displayedUserMessage(text).text;
}

export function userEchoIndex(messages: ChatMessage[], incoming: ChatMessage): number {
  if (incoming.role !== "user" || !incoming.turnId) return -1;
  const text = displayedUserPrompt(incoming.text);
  return messages.findIndex((entry) => entry.role === "user"
    && (entry.clientMessageId ? entry.id === entry.clientMessageId : /^(local-|scheduled-|workflow-)/.test(entry.id))
    && entry.turnId === incoming.turnId
    && (text === entry.text || text.startsWith(`${entry.text}\n\nAttached context:\n`))
    && JSON.stringify((entry.attachments ?? []).map((item) => item.path))
      === JSON.stringify((incoming.attachments ?? []).map((item) => item.path)));
}

/** A prior writer could persist one local prompt before and after its turn ID
 * arrived. Keep its first timeline position and freshest identified contents.
 * Distinct IDs remain distinct even when the user sent identical text. */
function collapseRepeatedUserIds(messages: ChatMessage[]): ChatMessage[] {
  const canonical = new Map<string, ChatMessage>();
  let duplicated = false;
  for (const message of messages) {
    if (message.role !== "user") continue;
    const previous = canonical.get(message.id);
    if (!previous) canonical.set(message.id, message);
    else {
      duplicated = true;
      if (message.turnId || !previous.turnId) canonical.set(message.id, {
        ...previous,
        ...message,
        timelineOrder: previous.timelineOrder ?? message.timelineOrder,
        attachments: message.attachments ?? previous.attachments,
        skillReferences: message.skillReferences ?? previous.skillReferences,
        skillsFolder: message.skillsFolder ?? previous.skillsFolder,
        skillDependencies: message.skillDependencies ?? previous.skillDependencies,
        skillUsage: message.skillUsage ?? previous.skillUsage,
        provenance: message.provenance ?? previous.provenance,
        steerStatus: message.steerStatus === "read" || previous.steerStatus === "read" ? "read" : message.steerStatus ?? previous.steerStatus,
        steerRuntimeId: message.steerRuntimeId ?? previous.steerRuntimeId,
      });
    }
  }
  if (!duplicated) return messages;
  const emitted = new Set<string>();
  return messages.flatMap((message) => {
    if (message.role !== "user") return [message];
    if (emitted.has(message.id)) return [];
    emitted.add(message.id);
    return [canonical.get(message.id) ?? message];
  });
}

/** One-to-one reconciliation: two intentional identical sends remain two rows. */
export function reconcileUserMessages(incoming: ChatMessage[], live: ChatMessage[]): { messages: ChatMessage[]; matchedIds: Set<string> } {
  const matchedIds = new Set<string>();
  const sanitizedLive = live.map((message) => restoreNoticeProvenance(sanitizeSkillUsage(sanitizeMessageSkillDependencies(message))));
  const byId = new Map(sanitizedLive.map((message) => [message.id, message]));
  const byTurn = new Map<string, ChatMessage[]>();
  for (const message of sanitizedLive) {
    if (!message.turnId || message.role !== "user") continue;
    const entries = byTurn.get(message.turnId) ?? [];
    entries.push(message);
    byTurn.set(message.turnId, entries);
  }
  const messages = collapseRepeatedUserIds(incoming.map((message) => restoreNoticeProvenance(sanitizeSkillUsage(sanitizeMessageSkillDependencies(message))))).map((message) => {
    if (message.role !== "user") return message;
    const candidates = byId.has(message.id) ? [] : (byTurn.get(message.turnId ?? "") ?? []).filter((entry) => !matchedIds.has(entry.id));
    const existing = byId.get(message.id) ?? candidates[userEchoIndex(candidates, message)];
    if (!existing) return message;
    matchedIds.add(existing.id);
    return { ...message, ...(existing.id === message.id ? existing : {}), timelineOrder: message.timelineOrder ?? existing.timelineOrder, text: existing.text, attachments: existing.attachments ?? message.attachments,
      clientMessageId: existing.clientMessageId ?? (existing.id !== message.id ? existing.id : undefined),
      steerStatus: existing.steerStatus === "read" || message.steerStatus === "read" ? "read" as const : existing.steerStatus ?? message.steerStatus,
      steerRuntimeId: existing.steerRuntimeId ?? message.steerRuntimeId,
      skillReferences: existing.skillReferences ?? message.skillReferences, skillsFolder: existing.skillsFolder ?? message.skillsFolder,
      skillDependencies: existing.skillDependencies ?? message.skillDependencies,
      provenance: existing.provenance ?? message.provenance,
      skillUsage: existing.skillUsage ?? message.skillUsage };
  });
  return { messages, matchedIds };
}
