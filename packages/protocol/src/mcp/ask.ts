// `mythra_ask`: Mythra's own question tool, for agents whose provider has none that takes every kind
// of answer (capability `mythraAsk`). The question is an ordinary Request row, so the card, the
// Inbox, notifications and a sub-agent's routing to its parent are the same as for a provider's own
// question. A call waits only as long as every MCP client allows, then says to call again.
import { z } from "zod";

export const ASK_LIMITS = { questions: 4, options: 8 } as const;

const AskOption = z.strictObject({
  label: z.string().min(1).max(200).describe("1-5 words."),
  description: z.string().max(500).optional().describe("One short line: what choosing it means."),
});

const AskQuestion = z.strictObject({
  question: z.string().min(1).max(2_000).describe("One clear question."),
  header: z.string().max(40).optional().describe("A one- or two-word topic, like Database."),
  options: z
    .array(AskOption)
    .max(ASK_LIMITS.options)
    .default([])
    .describe("The choices, the one you recommend first. Leave out for a free-text answer."),
  multiSelect: z.boolean().default(false).describe("The user may pick several options."),
});

export const AskInput = z
  .strictObject({
    questions: z.array(AskQuestion).min(1).max(ASK_LIMITS.questions).optional(),
    requestId: z
      .string()
      .optional()
      .describe("Instead of questions: keep waiting for a question you already asked."),
  })
  .refine((a) => (a.questions === undefined) !== (a.requestId === undefined), {
    message: "give either questions or requestId",
  });

export const AskResult = z.object({
  requestId: z.string(),
  /** `closed`: the question ended without an answer (the run stopped). */
  status: z.enum(["answered", "skipped", "waiting", "closed"]),
  /** Per question, in order: the labels picked, then anything the user typed. */
  answers: z.array(z.object({ question: z.string(), answers: z.array(z.string()) })).optional(),
  next: z.string().optional(),
});

export type AskArgs = z.output<typeof AskInput>;
export type AskOutcome = z.infer<typeof AskResult>;
