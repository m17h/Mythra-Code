// How a parent agent sees its child's approval or question, and how its answer becomes the same
// RequestAnswer the UI would send (decisions/0006, subagents.md §4.5). Pure: no store, no I/O.
import type { Request, RequestAnswer } from "@mythra/protocol";
import type { ChildRequestView, McpDecision, RequestAnswerArgs } from "@mythra/protocol/mcp";
import { ToolError } from "./context.ts";
import { cutBytes } from "./results.ts";

const DETAIL_MAX = 4 * 1024;
const BRIEF_PREVIEW = 300;

export interface RouteFacts {
  taskId: string;
  childThreadId: string;
  deadlineAt: string;
}

const DECISION_KIND = { allow: "allow", allow_for_task: "allowSession", deny: "deny" } as const;

function decisionsOf(r: Request): McpDecision[] {
  if (r.prompt.kind === "question") return ["deny"];
  const kinds = new Set(r.options.map((o) => o.kind));
  return (Object.keys(DECISION_KIND) as McpDecision[]).filter((d) => kinds.has(DECISION_KIND[d]));
}

export function requestView(r: Request, f: RouteFacts): ChildRequestView {
  const base = {
    requestId: r.id,
    taskId: f.taskId,
    childThreadId: f.childThreadId,
    decisions: decisionsOf(r),
    deadline: f.deadlineAt,
  };
  const p = r.prompt;
  if (p.kind === "question") {
    return {
      ...base,
      kind: "question",
      title: p.questions[0]?.text ?? "A question",
      questions: p.questions.map((q) => ({
        id: q.id,
        text: q.text,
        ...(q.options ? { options: q.options.map((o) => ({ id: o.id, label: o.label })) } : {}),
        multiSelect: q.multiSelect,
        allowText: q.allowText,
      })),
    };
  }
  const approval = p.kind === "approval" ? p : null;
  const detail = approval?.detail ? cutBytes(approval.detail, DETAIL_MAX) : null;
  return {
    ...base,
    kind: "approval",
    title: approval?.title ?? p.kind,
    ...(approval ? { action: approval.action } : {}),
    ...(approval?.command ? { command: approval.command } : {}),
    ...(approval?.cwd ? { cwd: approval.cwd } : {}),
    ...(detail ? { detail: detail.text, detailTruncated: detail.truncated } : {}),
    ...(approval?.paths?.length ? { paths: approval.paths } : {}),
  };
}

export type Decided = McpDecision | "answered";

/** The parent's tool arguments as a RequestAnswer; refuses anything the request can't take. */
export function answerFor(
  r: Request,
  a: RequestAnswerArgs,
): { answer: RequestAnswer; decided: Decided } {
  const p = r.prompt;
  if (p.kind === "question") {
    if (a.decision === "deny") {
      const text = a.note
        ? `The parent agent declined: ${a.note}`
        : "The parent agent declined to answer.";
      const answers = p.questions.map((q) => ({ questionId: q.id, optionIds: [], text }));
      return { answer: { kind: "question", answers }, decided: "deny" };
    }
    if (a.decision) refuse("A question takes answers (or decision 'deny' to decline it).");
    const given = new Map((a.answers ?? []).map((x) => [x.questionId, x]));
    const answers = p.questions.map((q) => {
      const x = given.get(q.id);
      const known = new Set(q.options?.map((o) => o.id) ?? []);
      const optionIds = x?.optionIds ?? [];
      const text = x?.text?.trim() ? x.text.trim() : undefined;
      if (optionIds.some((id) => !known.has(id))) refuse(`Unknown option for question ${q.id}.`);
      if (!q.multiSelect && optionIds.length > 1) refuse(`Question ${q.id} takes one option.`);
      if (text && !q.allowText) refuse(`Question ${q.id} doesn't take free text.`);
      if (optionIds.length === 0 && !text) refuse(`Answer question ${q.id}.`);
      return { questionId: q.id, optionIds, ...(text ? { text } : {}) };
    });
    for (const id of given.keys()) {
      if (!p.questions.some((q) => q.id === id)) refuse(`No question ${id} in this request.`);
    }
    return { answer: { kind: "question", answers }, decided: "answered" };
  }
  if (p.kind !== "approval") refuse("Only a child's approvals and questions can be answered.");
  if (!a.decision) refuse("An approval needs a decision: allow, allow_for_task or deny.");
  if (a.answers) refuse("answers are for questions; an approval takes a decision.");
  const option = r.options.find((o) => o.kind === DECISION_KIND[a.decision as McpDecision]);
  if (!option) {
    throw new ToolError(
      "unsupported",
      `This request doesn't offer ${a.decision}; it takes ${decisionsOf(r).join(", ")}.`,
    );
  }
  const answer: RequestAnswer = {
    kind: "approval",
    optionId: option.id,
    ...(a.note ? { feedback: a.note } : {}),
  };
  return { answer, decided: a.decision };
}

function refuse(message: string): never {
  throw new ToolError("refused", message);
}

export interface RequestBlockItem {
  view: ChildRequestView;
  /** `"Write tests" (claude · opus, access ask, worktree C:/m/wt/ab12)`. */
  child: string;
  brief: string;
}

/** The wake's request block (subagents.md §4.5): what to judge, and how to answer it. */
export function requestsWakeText(items: readonly RequestBlockItem[]): string {
  const parts = items.map(({ view: v, child, brief }) => {
    const lines = [
      `Request ${v.requestId} from your sub-agent ${child}, task ${v.taskId} in thread ${v.childThreadId}:`,
    ];
    if (v.kind === "approval") {
      lines.push(`  Wants approval (${v.action ?? "other"}): ${v.title}`);
      if (v.command) lines.push(`  Command: ${v.command}`);
      if (v.cwd) lines.push(`  In: ${v.cwd}`);
      if (v.paths?.length) lines.push(`  Paths: ${v.paths.join(", ")}`);
      if (v.detail) lines.push(`  Detail${v.detailTruncated ? " (cut)" : ""}:\n${v.detail}`);
      lines.push(`  Decisions: ${v.decisions.join(", ")}`);
    } else {
      for (const q of v.questions ?? []) {
        const opts = q.options?.map((o) => `${o.id}=${o.label}`).join(", ");
        lines.push(`  Question ${q.id}: ${q.text}${opts ? ` [options: ${opts}]` : ""}`);
      }
    }
    const preview = brief.length > BRIEF_PREVIEW ? `${brief.slice(0, BRIEF_PREVIEW)}…` : brief;
    lines.push(`  The child's task: ${preview}`);
    return lines.join("\n");
  });
  const deadline = items.map((i) => i.view.deadline).sort()[0] ?? "";
  return [
    "<mythra_child_requests>",
    "Your sub-agents are waiting on you. Mythra never asks the user about them: you decide, within your own access.",
    ...parts,
    `Answer each now with mythra_request_answer, before you end your turn. Unanswered requests are denied when your turn ends, or at ${deadline}.`,
    "</mythra_child_requests>",
  ].join("\n");
}
