// What the user sends from a thread's composer goes in view: the timeline goes to its end for it
// (useTranscriptScroll.ts), as nothing the agent writes makes it do.
import { newValue } from "../data/value.ts";

/** The last send, as an object of its own, so sending twice is two sends. */
export const sent = newValue<{ threadId: string } | null>(null);

export const noteSent = (threadId: string) => sent.set({ threadId });
