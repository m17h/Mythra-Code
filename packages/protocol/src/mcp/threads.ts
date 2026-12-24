// Finding the user's threads over `/mcp` (PLAN I3, decisions/0022). Reading one is
// `mythra_thread_read`; both only read Mythra's own records.
import { z } from "zod";
import { ProviderId } from "../primitives.ts";

export const THREAD_FIND_LIMITS = { results: 30, defaultResults: 10, queryChars: 256 };

export const ThreadFindInput = z.strictObject({
  query: z
    .string()
    .max(THREAD_FIND_LIMITS.queryChars)
    .optional()
    .describe('Words in the title or messages; "quotes" for a phrase. Without it: the newest.'),
  limit: z.int().min(1).max(THREAD_FIND_LIMITS.results).default(THREAD_FIND_LIMITS.defaultResults),
});

export const ThreadFindResult = z.object({
  /** Title matches first, then the best message matches; without a query, the last used first. */
  threads: z.array(
    z.object({
      threadId: z.string(),
      link: z.string(),
      title: z.string(),
      /** The project's name, or null for a chat. */
      project: z.string().nullable(),
      sameProject: z.boolean(),
      status: z.string(),
      providerId: ProviderId,
      model: z.string(),
      updatedAt: z.string(),
      matches: z.array(
        z.object({
          position: z.int().min(0),
          itemId: z.string(),
          role: z.string(),
          text: z.string(),
        }),
      ),
    }),
  ),
  more: z.boolean(),
  next: z.string(),
});

export const THREAD_TOOLS = {
  mythra_thread_find: { access: "read", input: ThreadFindInput, result: ThreadFindResult },
} as const;

export type ThreadFindArgs = z.output<typeof ThreadFindInput>;
export type ThreadFindOutcome = z.infer<typeof ThreadFindResult>;
