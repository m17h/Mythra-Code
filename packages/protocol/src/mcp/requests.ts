// A sub-agent's approvals and questions go to its parent agent (decisions/0006, subagents.md §4.5):
// how the parent sees one (`ChildRequestView`, in its wake and in `TaskView.pending.requests`) and
// how it answers (`mythra_request_answer`). Agent-facing values are snake_case, like delegation.ts.
import { z } from "zod";

export const McpDecision = z.enum(["allow", "allow_for_task", "deny"]);
export type McpDecision = z.infer<typeof McpDecision>;

/** What the parent needs to judge a child's request; long text is cut, never silently dropped. */
export const ChildRequestView = z.object({
  requestId: z.string(),
  taskId: z.string(),
  childThreadId: z.string(),
  kind: z.enum(["approval", "question"]),
  /** Approvals: the action class the child's provider reported. */
  action: z
    .enum(["command", "fileChange", "network", "mcpTool", "outsideCheckout", "other"])
    .optional(),
  title: z.string(),
  command: z.string().optional(),
  cwd: z.string().optional(),
  /** The patch or other detail, cut to 4 KB (`detailTruncated`). */
  detail: z.string().optional(),
  detailTruncated: z.boolean().optional(),
  paths: z.array(z.string()).optional(),
  questions: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        options: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
        multiSelect: z.boolean(),
        allowText: z.boolean(),
      }),
    )
    .optional(),
  /** Approvals: the decisions this request accepts (a provider may not offer `allow_for_task`). */
  decisions: z.array(McpDecision),
  /** After this, an unanswered request is denied. */
  deadline: z.string(),
});
export type ChildRequestView = z.infer<typeof ChildRequestView>;

// ── mythra_request_answer (mutate-child) ─────────────────────────────────────

export const RequestAnswerInput = z.strictObject({
  requestId: z.string().describe("A pending request from one of your children."),
  decision: McpDecision.optional().describe(
    "Approvals: required. allow_for_task also allows the same kind of action for the rest of " +
      "the child's session. Questions: omit and give answers, or deny to decline.",
  ),
  answers: z
    .array(
      z.strictObject({
        questionId: z.string(),
        optionIds: z.array(z.string()).max(20).default([]),
        text: z.string().max(4000).optional(),
      }),
    )
    .max(20)
    .optional()
    .describe("Questions: one entry per question id."),
  note: z.string().max(2000).optional().describe("Sent to the child with your decision."),
});

export const RequestAnswerResult = z.object({
  requestId: z.string(),
  taskId: z.string(),
  childThreadId: z.string(),
  kind: z.enum(["approval", "question"]),
  decision: z.enum(["allow", "allow_for_task", "deny", "answered"]),
  next: z.string(),
});

export type RequestAnswerArgs = z.output<typeof RequestAnswerInput>;
export type RequestAnswerOutcome = z.infer<typeof RequestAnswerResult>;
