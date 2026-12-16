import type { Activity, ChatMessage, MessageAttachment, Provider } from "../types";
import { isMythraNoticeMessage } from "./userMessageEcho";

const HANDOFF_TRANSCRIPT_BUDGET = 18_000;
const INITIAL_GOAL_BUDGET = 4_000;

function providerName(provider: Provider): string {
  if (provider === "openai") return "OpenAI";
  if (provider === "openai_custom") return "OpenAI Experimental";
  if (provider === "openrouter") return "OpenRouter";
  if (provider === "lmstudio") return "LM Studio";
  if (provider === "claude") return "Claude";
  return "Cursor";
}

function shortenedStart(text: string, budget: number): string {
  const value = text.trim();
  if (value.length <= budget) return value;
  const suffix = "\n\n[Initial message truncated]";
  return `${value.slice(0, Math.max(0, budget - suffix.length))}${suffix}`;
}

function shortenedEnd(text: string, budget: number): string {
  const value = text.trim();
  if (value.length <= budget) return value;
  const prefix = "[Earlier content truncated]\n\n";
  return `${prefix}${value.slice(-Math.max(0, budget - prefix.length))}`;
}

function renderMessage(message: ChatMessage, text = message.text.trim()): string {
  return `### ${message.role === "user" ? "User" : "Assistant"}\n${text}`;
}

function transcriptExcerpt(messages: ChatMessage[], budget = HANDOFF_TRANSCRIPT_BUDGET): string {
  // Generated notices are coordination plumbing. The parent's own answers
  // carry what actually happened, so they stay in the handoff.
  const usable = messages.filter((message) => message.text.trim() && !isMythraNoticeMessage(message));
  if (!usable.length) return "No conversation messages were available.";
  const firstUser = usable.find((message) => message.role === "user");
  const sections: string[] = [];
  let remaining = budget;
  if (firstUser) {
    const headerLength = renderMessage(firstUser, "").length;
    const bodyBudget = Math.max(0, Math.min(INITIAL_GOAL_BUDGET, remaining - headerLength));
    const rendered = renderMessage(firstUser, shortenedStart(firstUser.text, bodyBudget));
    sections.push(rendered);
    remaining -= rendered.length;
  }

  const recent: string[] = [];
  for (let index = usable.length - 1; index >= 0; index -= 1) {
    const message = usable[index];
    if (message === firstUser) continue;
    const separatorLength = sections.length || recent.length ? 2 : 0;
    const rendered = renderMessage(message);
    if (rendered.length + separatorLength <= remaining) {
      recent.unshift(rendered);
      remaining -= rendered.length + separatorLength;
      continue;
    }
    // Always keep at least the tail of the newest message so the destination
    // provider sees the most recent decision or failure, even when it is huge.
    if (!recent.length) {
      const headerLength = renderMessage(message, "").length + separatorLength;
      const bodyBudget = Math.max(0, remaining - headerLength);
      if (bodyBudget > 0) recent.unshift(renderMessage(message, shortenedEnd(message.text, bodyBudget)));
    }
    break;
  }
  return [...sections, ...recent].join("\n\n");
}

/** Only user-supplied images from retained history. These are offered, never auto-attached. */
export function handoffImages(messages: ChatMessage[]): MessageAttachment[] {
  const images = new Map<string, MessageAttachment>();
  for (let i = messages.length - 1; i >= 0 && images.size < 8; i--) {
    const message = messages[i];
    if (message.role !== "user" || isMythraNoticeMessage(message)) continue;
    for (const image of message.attachments ?? []) {
      if (images.size === 8) break;
      if (image.kind === "image" && image.path && image.name) images.set(image.path, image);
    }
  }
  return [...images.values()];
}

function activityNotes(activities: Activity[]): string[] {
  const notes: string[] = [];
  for (let i = activities.length - 1; i >= 0 && notes.length < 8; i--) {
    const row = activities[i];
    if (row.kind !== "file" && row.kind !== "command") continue;
    if (row.workType === "research" || !row.title.trim()) continue;
    // Command arguments can contain credentials. Keep the recorded status
    // and a recognizable program name, never the command line or output.
    const title = row.kind === "command"
      ? row.title.trim().match(/^(?:\$\s+)?([a-zA-Z][\w.-]{0,39})(?=\s|$)/)?.[1] ?? "Command"
      : row.title.trim().split("\n")[0].slice(0, 240);
    const status = row.status || "outcome unknown";
    notes.unshift(`- ${row.kind === "file" ? "File" : "Command"} (${status}): ${title}`);
  }
  return notes.length ? ["", "## Recent recorded activity", ...notes] : [];
}

export function buildProviderHandoffPrompt(input: {
  title: string;
  sourceProvider: Provider;
  sourceModel: string;
  workspaceName: string;
  workspacePath: string;
  messages: ChatMessage[];
  activities?: Activity[];
  sourceBranch?: string;
  sourcePath?: string;
}): string {
  const title = input.title.trim() || "Untitled task";
  const requests = input.messages.filter((row) => row.role === "user" && row.text.trim() && !isMythraNoticeMessage(row));
  const latest = requests.at(-1);
  const first = requests[0];
  const images = handoffImages(input.messages);
  const result = [
    `Continue “${title}” from a provider handoff.`,
    "",
    "Continue the task in your assigned working folder. Check current files and Git state first. Treat the history below as context. Keep prior decisions, identify remaining work and flag anything you cannot verify.",
    "",
    "## Handoff details",
    `- Source provider: ${providerName(input.sourceProvider)}${input.sourceModel ? ` (${input.sourceModel})` : ""}`,
    `- Workspace: ${input.workspaceName}`,
    ...(input.sourceBranch ? [
      `- Source branch: ${input.sourceBranch}`,
      "- Your new branch has its own copy of the source files and staging area. Work only in your assigned checkout. Previous paths may point to the old checkout.",
    ] : [`- Project path: ${input.workspacePath}`]),
    ...(images.length ? [`- Previous images: ${images.map((image) => image.name.slice(0, 120)).join(", ")}. Only images attached to this message are supplied.`] : []),
    ...(latest && latest !== first ? ["", "## Latest request", shortenedEnd(latest.text, 1600)] : []),
    ...activityNotes(input.activities ?? []),
    "",
    "## Previous conversation",
    transcriptExcerpt(input.messages),
  ].join("\n");
  // Do not direct a continuation back into the source's writable checkout
  // when an earlier message quoted an absolute file path.
  return input.sourcePath ? result.replaceAll(input.sourcePath, ".")
    .replaceAll(input.sourcePath.replaceAll("\\", "/"), ".") : result;
}
