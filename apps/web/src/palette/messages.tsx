// The palette's search over what was said (`messages.search`): what you wrote and what agents replied,
// found by the engine as you type. What was found before stays until the new answer is there, so the
// list doesn't blink with every letter.
import type { CallResult } from "@mythra/client";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useClient, useProjects } from "../data/hooks.ts";
import { showMessage } from "../feedback/reveal.ts";
import { useMinute } from "../frame/clock.ts";
import { age } from "../frame/threads.ts";
import { threadPath } from "../routes/nav.ts";
import { useCapability } from "../thread-about/data.ts";
import { Icon } from "../ui/Icon.tsx";
import type { Mark } from "./rank.ts";
import type { PaletteItem } from "./types.ts";

type Result = CallResult<"messages.search">;

/** After the last letter typed. An answer takes a few milliseconds more. */
const WAIT_MS = 90;

export interface FoundMessages {
  items: readonly PaletteItem[];
  more: number;
  /** In place of matches, or under them. */
  note?: string | undefined;
  /** No answer yet. */
  waiting: boolean;
}

/** One letter starts thousands of words, but can be a whole one in Chinese or Japanese. */
const enough = (query: string) => query.length > 1 || /\P{ASCII}/u.test(query);

/** Null while there's nothing to search for, and with an engine that can't. */
export function useFoundMessages(typed: string, open: boolean): FoundMessages | null {
  const client = useClient();
  const served = useCapability("messageSearch");
  const navigate = useNavigate();
  const { projects } = useProjects();
  const now = useMinute();
  const [answer, setAnswer] = useState<{ result?: Result; error?: string } | null>(null);
  const query = typed.trim();
  const on = served && enough(query);

  useEffect(() => {
    if (!on) setAnswer(null);
    // While it fades out, what it shows stays.
    if (!on || !open) return;
    let current = true;
    const timer = setTimeout(() => {
      client.call("messages.search", { query: query.slice(0, 256) }).then(
        (result) => current && setAnswer({ result }),
        (err: unknown) =>
          current && setAnswer({ error: err instanceof Error ? err.message : String(err) }),
      );
    }, WAIT_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [client, on, open, query]);

  return useMemo(() => {
    if (!on) return null;
    const { result, error } = answer ?? {};
    const items = (result?.matches ?? []).map((m): PaletteItem => {
      const { threadId, itemId, seq, snippet } = m;
      const marks = m.marks.map(([start = 0, end = 0]): Mark => [start, end]);
      const said = snippet.replace(/^…|…$/g, "");
      const [first] = marks;
      const texts = first ? [said, snippet.slice(...first)] : [said];
      return {
        id: `message:${itemId}`,
        group: "In conversations",
        label: m.threadTitle,
        sub: projects.get(m.projectId as never)?.name,
        message: { who: m.role === "user" ? "You" : "Agent", snippet, marks },
        icon: <Icon name={m.role === "user" ? "person" : "chat"} size={16} />,
        meta: age(m.at, now),
        primary: {
          label: "show the message",
          run: () => {
            showMessage({ threadId, itemId, seq, texts });
            void navigate(threadPath(m.projectId, threadId));
          },
        },
      };
    });
    const note = error
      ? `Couldn't search the conversations: ${error}`
      : result?.reading
        ? "Older conversations are still being read, and can be found in a moment."
        : result && items.length === 0
          ? "No messages match."
          : undefined;
    return { items, more: result?.more ?? 0, note, waiting: !answer };
  }, [on, answer, projects, navigate, now]);
}
