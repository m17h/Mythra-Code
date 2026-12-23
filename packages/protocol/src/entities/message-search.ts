// Search over what was said (`messages.search`): the messages that have the words typed.
import { z } from "zod";
import { ItemId, ProjectId, ThreadId } from "../ids.ts";
import { Count, Iso } from "../primitives.ts";

export const MESSAGE_SEARCH_LIMITS = {
  /** Most messages one `messages.search` returns; the default is `defaultResults`. */
  results: 50,
  defaultResults: 20,
  /** One long conversation can't fill the results: its best matches only. */
  perThread: 3,
  queryChars: 256,
};

export const MessageMatch = z.object({
  threadId: ThreadId,
  projectId: ProjectId,
  /** As it shows in lists, with an attempt's letter. */
  threadTitle: z.string(),
  itemId: ItemId,
  /** Its place in the thread: how far back to load to reach it. */
  seq: Count,
  /** Who said it: `user` is you. */
  role: z.enum(["user", "agent"]),
  at: Iso,
  /** The message around the match on one line, without its Markdown marks. */
  snippet: z.string(),
  /** `[start, end)` of the matched words in `snippet`, in UTF-16 units, in order. */
  marks: z.array(z.tuple([Count, Count])),
});
export type MessageMatch = z.infer<typeof MessageMatch>;

export const MessageSearchResult = z.object({
  /** Best match first; of equally good ones, the thread used last. */
  matches: z.array(MessageMatch),
  /** How many more messages match. */
  more: Count,
  /** Conversations from before this version are still being read: older matches may be missing. */
  reading: z.boolean(),
});
export type MessageSearchResult = z.infer<typeof MessageSearchResult>;
