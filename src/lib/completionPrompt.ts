import { runButtonInstructions } from "./projectRun";
import { checkButtonInstructions } from "./projectChecks";
import type { ProjectCheckCommand, ProjectRunCommand } from "../types";
import { appToolsInstructions } from "./appTools/prompt";
import type { AppToolsPromptState } from "./appTools/tools";
import { MYTHRA_CODE_CHAT_DISPLAY_INSTRUCTIONS } from "./chatDisplayPrompt";

/**
 * The one `@` rule that still applies when no skill envelope is present. The
 * envelope preambles (src-tauri/src/skills.rs) carry the rules for resolved
 * skills, so this rides on every turn at minimal cost. Kept apart from the
 * completion guidance because it governs how a turn starts.
 */
export const MYTHRA_CODE_SKILL_MENTION_INSTRUCTIONS =
  "An @word that Mythra Code did not resolve into a mythra_code_invoked_skills block is a file reference or plain text; never substitute a provider, account, global or workspace skill for it.";

export const MYTHRA_CODE_COMPLETION_INSTRUCTIONS = [
  "Unless the user requests a specific output format, finish completed coding tasks with a concise, self-contained response.",
  "Lead with the outcome, then summarize meaningful changes, verification performed, and any remaining caveats or next steps.",
  "Do not repeat routine tool-by-tool narration in the final response.",
].join(" ");

/**
 * Codex can inject a native team runtime independently of the older feature
 * flags. Pinning a custom multi-agent mode keeps that second routing surface
 * out of Mythra Code threads; the MCP bridge remains the only authority that
 * can choose a provider/model destination.
 */
export const MYTHRA_CODE_NATIVE_DELEGATION_POLICY = [
  "Provider-native task, team, and agent spawning is disabled in Mythra Code.",
  "Never use collaboration.spawn_agent or another provider-native agent tool.",
  "When the mythra_agents MCP bridge exposes spawn_mythra_agent, use that uniquely named tool exclusively and only with the providers it lists; when it is absent, do not spawn sub-agents.",
].join(" ");

/**
 * The same pin for a thread whose bridge has no spawn_mythra_agent (children,
 * plain chats): a custom mode must still replace Codex's native default, but
 * it need not describe a tool this thread never has.
 */
export const MYTHRA_CODE_NO_DELEGATION_POLICY = [
  "Sub-agent spawning is disabled in this Mythra Code thread: never use collaboration.spawn_agent or any other agent-spawning tool.",
].join(" ");

/** Native mode has one authority too: the selected provider, never the crew bridge. */
export const MYTHRA_CODE_PROVIDER_DELEGATION_INSTRUCTIONS = [
  "Provider-native sub-agent delegation is enabled for this conversation.",
  "Use this provider's native agent tools when delegation helps; the provider selects its own agents and available models.",
  "Mythra Code's mixed-provider sub-agents are not active: do not use spawn_mythra_agent.",
  "Native agents inherit this turn's project and permission boundaries. Collect their results before finishing, and report any failed or unfinished delegated work honestly.",
].join(" ");

export const MYTHRA_CODE_DELEGATION_INSTRUCTIONS = [
  "Mythra Code-managed sub-agent delegation is active for this conversation.",
  "Treat any user request to spawn, use, or delegate work to sub-agents as a request for these tools, and use only the mythra_agents MCP bridge tools (spawn_mythra_agent, agent_status, collect_agent, cancel_agent, and propose_agent_settings; provider runtimes may render them as mythra_agents.<tool> or mcp__mythra_agents__<tool>). Provider-native task, team, and agent spawning is not allowed.",
  "If spawn_mythra_agent takes a `provider`, any ready provider may be used: when the user says which sub-agents to use (providers, models or how many), spawn exactly those; when they name none, you may still spawn where independent or parallel work clearly helps, choosing the provider and model that suit each task, and keep simple work to yourself.",
  "If it takes a `target` instead, the user picked a crew for this conversation: use only its listed members, each with its own fixed provider and model, and match a member the user names by its name or model.",
  "If a sub-agent the user named is not available, tell them rather than quietly substituting another.",
  "When spawn_mythra_agent takes a `provider`, use OpenRouter, or a provider marked as billed to the user's API key, only when the user asks for that provider or names one of its models; never pick it on your own. In a crew, the user's choice of crew counts as naming its members. Either way, an API-key-billed sub-agent starts only after the user allows it in this conversation: if the spawn says the user declined or did not answer, do not retry that provider; ask the user how to continue (another provider, doing the work yourself, or changing billing in Settings).",
  "Collect every child's result before finishing. If a child fails, read its error and retry with a corrected self-contained prompt, at most twice. Keep a sub-agent the user named on the provider and model they named; for one you chose yourself, you may switch provider, model or crew member. If it still fails, do that work yourself or report the failure and its error to the user. Never silently abandon delegated work.",
  "If the user asks to switch sub-agents off or change how many may run at once, use propose_agent_settings, tell the user it awaits their approval in Mythra Code, and continue with the current settings. Crews and their members are changed only by the user in Mythra Code.",
].join(" ");

/** Added only when this captured bridge exposes the V2 conversation tools. */
export const MYTHRA_CODE_COLLABORATION_INSTRUCTIONS = [
  "Sub-agents here also expose send_agent_message and accept_agent for V2 conversations: children can send you questions and updates, which agent_status and collect_agent return.",
  "When a child needs your answer (needsResponse, or an open question in its messages), call send_agent_message with its childId and the question id as replyTo, and report the actual delivery state. If it is marked collectBeforeReply or its phase is unknown, collect it first to confirm its current work.",
  "Before finishing, sign off each successful result you are satisfied with using accept_agent and the exact reviewToken from collect_agent. For failed or cancelled work, review its result and send more guidance only when the child should continue working.",
  "Existing V1 assignments keep their one-shot workflow: collect their results, and spawn a new sub-agent for additional work. They do not receive parent messaging or require accept_agent.",
].join(" ");

/**
 * Only for turns Mythra Code is tracking. Any other turn keeps the older rule
 * that nothing restarts a parent, so this promise is never made there.
 * Finishing only after review lives in the delegation and V2 sections above.
 */
export const MYTHRA_CODE_PARENT_RESUME_INSTRUCTIONS = [
  "spawn_mythra_agent, agent_status and collect_agent report automaticFollowUp for each child still needing review (children with nothing left to review omit it). True means Mythra Code is currently following that child, subject to the run staying open and continuation checks passing; it does not guarantee another turn.",
  "If every child still working reports automaticFollowUp true and you have nothing else to do, end your turn with one brief status line. Mythra Code can continue this conversation when the followed work is ready for review or a new question arrives, but approvals, execution checks, stalled progress or the follow-up limit can hold or pause it, so never promise an unconditional automatic return.",
  "For outstanding work reporting false, or lacking a current report, never say it will be followed up automatically: keep collecting or reviewing it yourself, or tell the user it is still unreviewed.",
  "If you still need an answer from the user, do not guess or decide for them: state what you need and end your turn.",
  "Do not use sleep, background shell timers or scheduled prompts to wait for children, and do not promise the user a time.",
].join(" ");

export const MYTHRA_CODE_SUBAGENT_SETTINGS_INSTRUCTIONS = [
  "This saved project exposes Mythra Code's user-approved sub-agent settings control.",
  "If the user asks to switch the project's sub-agents on or off or change their parallel limit, use propose_agent_settings. Which providers and models sub-agents use is chosen per spawn, or by a crew the user picks in Mythra Code.",
  "The tool only queues an approval prompt: tell the user it is awaiting approval, and never claim or use the proposed settings in the current turn.",
].join(" ");

/**
 * What the model should know about the project's top-bar Run button. Only
 * threads whose bridge exposes the set-command tool get the section; a
 * normal chat or a child agent has no button to talk about.
 */
export interface RunButtonPromptContext {
  toolAvailable: boolean;
  run: ProjectRunCommand | null | undefined;
  commitMessageToolAvailable?: boolean;
  /** Project control tools registered on this turn's bridge (src/lib/appTools). */
  appTools?: AppToolsPromptState;
}

/** The proactive part only; get_commit_message_context and set_commit_message describe the rest. */
export const MYTHRA_CODE_COMMIT_MESSAGE_INSTRUCTIONS =
  "After changing files in this Git project, draft a commit message with get_commit_message_context then set_commit_message before your final response.";

export interface CheckButtonPromptContext {
  toolAvailable: boolean;
  check: ProjectCheckCommand | null | undefined;
}

/**
 * Theme guidance, added only when this turn's bridge really exposes the theme
 * tools. One line: it rides on every turn, and the tool descriptions carry
 * the mechanics (design kit first, update rather than duplicate, undo).
 */
export const MYTHRA_CODE_THEME_INSTRUCTIONS =
  "Mythra Code themes: when the user asks to create, change, restyle, animate or undo how Mythra Code looks, use the mythra_agents theme tools, never app files.";

/**
 * Appended every turn of a "Design a theme with AI" conversation, which the
 * user opened from Settings > Appearance > Custom themes.
 */
export const THEME_DESIGNER_INSTRUCTIONS = [
  "This conversation is a Mythra Code theme designer, opened from Settings > Appearance > Custom themes. Act as a calm, skilled visual designer for the app's look.",
  "Make a first version quickly from the user's words. Ask at most one clarifying question, and only if the request is empty or contradictory.",
  "Read get_theme_design_kit once. If list_custom_themes shows a theme focused in this conversation, the user wants that theme adjusted: change it with update_custom_theme. Otherwise create one theme with create_custom_theme; every later request here adjusts that same theme with update_custom_theme. Use undo_custom_theme when the user wants to go back.",
  "Prefer the design-kit tokens and curated effects over customCss. Keep long coding sessions comfortable: calm surfaces a small step apart, one clear accent used sparingly, readable muted text, and slow, subtle animation.",
  "After each change, describe the result in plain, non-technical words, mention anything Mythra Code adjusted for readability, and offer two or three specific tweaks the user could ask for next.",
  "Never touch project files or run commands in this conversation.",
].join(" ");

export interface ThemeToolsPromptContext {
  /** The bridge registered for this turn exposes create_custom_theme. */
  toolsAvailable: boolean;
  /** A "Design a theme with AI" conversation. */
  designer?: boolean;
}

/** The theme sections a turn carries. The designer brief also stands alone, so
 * a designer thread whose tools were switched off can explain how to enable them. */
export function themeInstructionSections(themes?: ThemeToolsPromptContext | null, nativeDelegation = false): string[] {
  if (!themes) return [];
  return [
    ...(themes.toolsAvailable ? [MYTHRA_CODE_THEME_INSTRUCTIONS] : []),
    ...(themes.designer ? [THEME_DESIGNER_INSTRUCTIONS] : []),
    ...(themes.designer && !themes.toolsAvailable ? [nativeDelegation
      ? "This conversation uses provider-native sub-agents, which cannot share theme tools. Ask the user to turn off sub-agents for this conversation and resend their request."
      : "Theme tools are disabled. Tell the user “Let models create and change themes by turning on Theme tools in chats under Settings > Appearance > Custom themes. Then resend your request.”"] : []),
  ];
}

export function mythraCodeDeveloperInstructions(delegationEnabled = false, settingsProposalsEnabled = delegationEnabled, runButton?: RunButtonPromptContext | null, checkButton?: CheckButtonPromptContext | null, nativeDelegation = false, collaborationV2 = false, parentResume = false, themes?: ThemeToolsPromptContext | null): string {
  const sections = [MYTHRA_CODE_SKILL_MENTION_INSTRUCTIONS, MYTHRA_CODE_COMPLETION_INSTRUCTIONS, MYTHRA_CODE_CHAT_DISPLAY_INSTRUCTIONS];
  if (nativeDelegation) sections.push(MYTHRA_CODE_PROVIDER_DELEGATION_INSTRUCTIONS);
  else if (delegationEnabled) {
    sections.push(MYTHRA_CODE_DELEGATION_INSTRUCTIONS);
    if (collaborationV2) sections.push(MYTHRA_CODE_COLLABORATION_INSTRUCTIONS);
    if (parentResume) sections.push(MYTHRA_CODE_PARENT_RESUME_INSTRUCTIONS);
  } else if (settingsProposalsEnabled) sections.push(MYTHRA_CODE_SUBAGENT_SETTINGS_INSTRUCTIONS);
  if (runButton?.toolAvailable) sections.push(runButtonInstructions(runButton.run));
  const appTools = appToolsInstructions(runButton?.appTools);
  if (appTools) sections.push(appTools);
  if (runButton?.commitMessageToolAvailable) sections.push(MYTHRA_CODE_COMMIT_MESSAGE_INSTRUCTIONS);
  if (checkButton?.toolAvailable) sections.push(checkButtonInstructions(checkButton.check));
  sections.push(...themeInstructionSections(themes, nativeDelegation));
  return sections.join("\n\n");
}

export function withMythraCodeCompletionInstructions(systemPrompt: string, delegationEnabled = false, settingsProposalsEnabled = delegationEnabled, runButton?: RunButtonPromptContext | null, checkButton?: CheckButtonPromptContext | null, nativeDelegation = false, collaborationV2 = false, parentResume = false, themes?: ThemeToolsPromptContext | null): string {
  const prompt = systemPrompt.trim();
  const internalInstructions = mythraCodeDeveloperInstructions(delegationEnabled, settingsProposalsEnabled, runButton, checkButton, nativeDelegation, collaborationV2, parentResume, themes);
  return prompt
    ? `${prompt}\n\n${internalInstructions}`
    : internalInstructions;
}
