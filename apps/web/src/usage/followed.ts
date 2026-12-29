// What the sidebar's Usage row follows when it switches automatically (decisions/0025): the model of the
// thread the user is in, never a sub-agent's, however deep the one on screen is or however the user got
// to it; on New thread, the model chosen in the message box; anywhere else, what it followed last.
import { selectThread } from "@mythra/client";
import { useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { composing } from "../composer/composing.ts";
import { useSelector, useThreadUnavailable } from "../data/hooks.ts";
import { newValue, useValue } from "../data/value.ts";
import { useThreadTopics } from "../inbox/data.ts";
import { type Followed, lineOf } from "./footer.ts";

/** What this window's row followed last. */
const last = newValue<Followed | null>(null);

export function useFollowed(): {
  /** Null before there was anything to follow. */
  followed: Followed | null;
  /** On something the engine hasn't told about yet: the row keeps what it shows. */
  loading: boolean;
} {
  // A sub-agent's page lies over its thread's, whose id leads the path.
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  // Joined, so it's the same value until the line itself changes.
  const line = useSelector((s) => (threadId ? lineOf(s.entities.thread, threadId).join(",") : ""));
  const [, ...parents] = line.split(",");
  // The page opens its own thread. The threads above one opened directly may not be here yet.
  useThreadTopics(parents);
  const top = parents.at(-1) ?? threadId;
  const thread = useSelector((s) => (top ? selectThread(s, top as never) : undefined));
  const gone = useThreadUnavailable(top);
  const box = useValue(composing);
  const before = useValue(last);

  const now = top ? (gone ? undefined : (thread?.binding ?? null)) : box;
  useEffect(() => {
    if (now) last.set(now);
  }, [now]);
  return { followed: now ?? before, loading: now === null };
}
