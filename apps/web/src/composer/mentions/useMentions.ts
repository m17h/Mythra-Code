// The `@` file picker (M3.29, keyboard.md › Composer): the mention being typed at the caret, what
// the engine found for it (`files.search`, a query), the active row, and the files picked in this
// box. While the picker is open it takes ↑/↓, Enter, Tab and Esc before the box does.
import type { ProjectId, ThreadId } from "@mythra/protocol";
import { type KeyboardEvent, type RefObject, useEffect, useId, useState } from "react";
import { useClient } from "../../data/hooks.ts";
import { describe } from "../submit.ts";
import { insertMention, mentionFor, type Typing, typingAt } from "./tokens.ts";

/** Where the picker looks: the folder a thread works in, or what a new thread of a project gets. */
export type MentionSource = { threadId: ThreadId } | { projectId: ProjectId };

const LIMIT = 50;
/** Typing pauses this long before the engine is asked: the listing is cached, the round trip isn't. */
const WAIT_MS = 60;

/** The mentions picked in each box while the app runs, so the highlight outlives a thread switch. */
const pickedBy = new Map<string, Set<string>>();
const NONE: ReadonlySet<string> = new Set();

function pickedIn(box: string): Set<string> {
  let set = pickedBy.get(box);
  if (!set) {
    set = new Set();
    pickedBy.set(box, set);
  }
  return set;
}

interface Found {
  /** The mention it was found for (where its `@` is), and the query. */
  start: number;
  query: string;
  files: readonly string[];
  truncated: boolean;
}

export interface Mentions {
  open: boolean;
  query: string;
  files: readonly string[];
  active: number;
  /** Nothing found yet for this mention. */
  loading: boolean;
  truncated: boolean;
  error: string | undefined;
  /** The mentions picked in this box: the field highlights them. */
  picked: ReadonlySet<string>;
  listId: string;
  setActive: (i: number) => void;
  pick: (path: string) => void;
  /** The text or the caret moved: read the mention at the caret again. */
  track: (el: HTMLTextAreaElement) => void;
  setFocused: (focused: boolean) => void;
  /** A key in the field: true when the picker took it. */
  onKey: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

const same = (a: Typing | null, b: Typing | null) =>
  a === b || (!!a && !!b && a.start === b.start && a.end === b.end && a.query === b.query);

export function useMentions({
  source,
  field,
  text,
  setText,
}: {
  /** None: no picker (a new chat, or an engine without `fileMentions`). */
  source: MentionSource | undefined;
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  setText: (text: string) => void;
}): Mentions {
  const client = useClient();
  const listId = useId();
  const threadId = source && "threadId" in source ? source.threadId : undefined;
  const projectId = source && "projectId" in source ? source.projectId : undefined;
  const box = threadId ? `thread:${threadId}` : projectId ? `project:${projectId}` : "";
  const [typing, setTyping] = useState<Typing | null>(null);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string>();
  const [active, setActive] = useState(0);
  const [, setPickedCount] = useState(0);

  const open = !!box && focused && typing !== null && dismissed !== typing.start;
  const start = typing?.start;
  const query = typing?.query;

  // The text changed from outside the field (sent, a draft arrived): the mention may be gone.
  useEffect(() => {
    const el = field.current;
    const next =
      el && el.value === text && el.selectionStart === el.selectionEnd
        ? typingAt(text, el.selectionStart)
        : null;
    setTyping((now) => (same(now, next) ? now : next));
  }, [field, text]);

  useEffect(() => {
    if (!open || start === undefined || query === undefined) return;
    const where = threadId ? { threadId } : projectId ? { projectId } : null;
    if (!where) return;
    let live = true;
    const timer = setTimeout(() => {
      client.call("files.search", { ...where, query, limit: LIMIT }).then(
        (r) => {
          if (!live) return;
          const files = (Array.isArray(r?.files) ? r.files : []).flatMap((f) =>
            typeof f?.path === "string" ? [f.path] : [],
          );
          setFound({ start, query, files, truncated: r?.truncated === true });
          setError(undefined);
          setActive(0);
        },
        (err: unknown) => {
          if (live) setError(describe(err));
        },
      );
    }, WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, open, start, query, threadId, projectId]);

  // Results for an earlier query of the same mention stay until the new ones come.
  const shown = found && found.start === start ? found : null;
  const files = open && shown ? shown.files : [];
  const at = Math.min(active, Math.max(0, files.length - 1));

  function pick(path: string) {
    if (!typing) return;
    const next = insertMention(text, typing, path);
    pickedIn(box).add(mentionFor(path));
    setPickedCount((n) => n + 1);
    setTyping(null);
    setText(next.text);
    const el = field.current;
    // After React writes the value, which moves the caret to the end.
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  }

  return {
    open,
    query: query ?? "",
    files,
    active: at,
    loading: open && !shown && !error,
    truncated: !!shown?.truncated,
    error: open ? error : undefined,
    picked: box ? pickedIn(box) : NONE,
    listId,
    setActive,
    pick,
    track(el) {
      if (!box) return;
      const next =
        el.selectionStart === el.selectionEnd ? typingAt(el.value, el.selectionStart) : null;
      setTyping((now) => (same(now, next) ? now : next));
      if (!next) setDismissed(null);
    },
    setFocused,
    onKey(event) {
      if (!open || !typing) return false;
      if (event.key === "Escape") {
        setDismissed(typing.start);
        return true;
      }
      if (!files.length || event.altKey || event.ctrlKey || event.metaKey) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((at + step + files.length) % files.length);
        return true;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        const path = files[at];
        if (path !== undefined) pick(path);
        return true;
      }
      return false;
    },
  };
}
