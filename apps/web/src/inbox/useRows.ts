// The Inbox's rows as they stand on screen (M4.6): the Desk's entries and the open threads in the
// default order, with the user's pins and moves, held in place while the page is open.
import type { EntityOf } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { isChats } from "../data/chats.ts";
import { useClient, useDesk, useProjects, useSelector } from "../data/hooks.ts";
import { useThreadsVersion } from "../frame/clock.ts";
import { useAllThreads } from "../palette/threads.ts";
import { landButton } from "../receipt/land.ts";
import { useCapability } from "../thread-about/data.ts";
import { groupAttempts } from "./groups.ts";
import {
  afterMove,
  arrange,
  type BaseSection,
  baseRows,
  findRow,
  hold,
  type InboxRow,
  isMoved,
  moveRow,
  SECTIONS,
  type Sections,
  threadsOf,
  togglePin,
} from "./order.ts";
import { useInboxPrefs } from "./prefs.ts";

type Thread = EntityOf<"thread">;

/** Kept, and neither landed nor waiting in a pull request (receipt/land.ts decides, as there). */
const toLand = (t: Thread) =>
  landButton({ thread: t, supported: true, canCall: true, starting: false }).phase !== "hidden";

/**
 * Which kept attempts have a worktree to land from: one that worked in the project folder is on the
 * user's branch already. Their projects' topics say it, open only while there's one to ask about.
 */
function useWorktrees(threads: readonly Thread[]) {
  const client = useClient();
  const land = useCapability("land");
  const key = useMemo(() => {
    const ids = land ? threads.filter(toLand).map((t) => t.projectId) : [];
    return [...new Set(ids)].sort().join(",");
  }, [threads, land]);
  useEffect(() => {
    if (!key) return;
    const subs = key
      .split(",")
      .map((id) => client.subscribe("project", { projectId: id as ProjectId }));
    return () => {
      for (const s of subs) s.unsubscribe();
    };
  }, [client, key]);
  const checkouts = useSelector((s) => s.entities.checkout);
  return useCallback(
    (t: Thread) => {
      const c = t.checkoutId ? checkouts.get(t.checkoutId) : undefined;
      return c?.kind === "worktree" && !c.removedAt;
    },
    [checkouts],
  );
}

/**
 * What's on screen: rows keep their place until the page is opened again, except where the user puts
 * them. Until everything was read there's nothing to hold on to, so the order is simply followed.
 */
function useShown(next: Sections, settled: boolean) {
  const [state, setState] = useState({ next, shown: next, settled });
  let now = state;
  if (state.next !== next || state.settled !== settled) {
    now = { next, shown: state.settled ? hold(state.shown, next) : next, settled };
    setState(now);
  }
  const show = useCallback((shown: Sections) => setState((s) => ({ ...s, shown })), []);
  return { shown: now.shown, show };
}

export function useInboxRows() {
  const { entries, status } = useDesk();
  const { projects } = useProjects();
  const listed = useAllThreads(true, useThreadsVersion());
  const order = useInboxPrefs();
  const inWorktree = useWorktrees(listed.threads);
  const { prefs } = order;

  const base = useMemo(
    () =>
      baseRows(entries, listed.threads, {
        isChat: (id) => isChats(projects.get(id as ProjectId)),
        canLand: (t) => inWorktree(t) && toLand(t),
      }),
    [entries, listed.threads, projects, inWorktree],
  );
  const tasks = useMemo(() => groupAttempts(base), [base]);
  const next = useMemo(() => arrange(tasks, prefs), [tasks, prefs]);
  const loading = status?.phase !== "live" && status?.phase !== "stale";
  const settled = !loading && order.ready && (listed.read || listed.error !== undefined);
  const { shown, show } = useShown(next, settled);
  const onPage = useMemo(
    () =>
      new Map<string, BaseSection>(
        SECTIONS.flatMap((k) => shown[k])
          .flatMap((r) => [r, ...(r.attempts ?? [])])
          .map((r) => [r.id, r.section]),
      ),
    [shown],
  );

  /** One place up or down in its section, an attempt with its task; false when it's at the end already. */
  const move = (row: InboxRow, by: 1 | -1): boolean => {
    const moved = moveRow(shown, row.id, by);
    if (!moved) return false;
    show(moved);
    const known = new Set(listed.threads.map((t) => t.id as string));
    for (const e of entries) if (e.threadId) known.add(e.threadId);
    order.save(afterMove(moved, row.id, prefs, known));
    return true;
  };
  /** False when no more pins fit. */
  const pin = (row: InboxRow): boolean => {
    const pins = togglePin(prefs, ...threadsOf(findRow(shown, row.id)?.row ?? row));
    if (pins) order.save(pins);
    return pins !== null;
  };
  const reset = () => {
    const plain = { ...prefs, order: [] };
    show(arrange(tasks, plain));
    order.save(plain);
  };

  return {
    /** Every row by itself, in its section. */
    base,
    /** As the page draws them: a task's attempts under it. */
    shown,
    /** Everything drawn, with what it is. */
    onPage,
    move,
    pin,
    /** Back to the default order, offered when a move changed what the page shows. */
    reset: useMemo(() => isMoved(tasks, prefs), [tasks, prefs]) ? reset : undefined,
    isPinned: (row: InboxRow) =>
      shown.pinned.some((r) => r.id === row.id || r.attempts?.some((a) => a.id === row.id)),
    canOrder: order.canSave,
    inWorktree,
    loading,
    /** Everything was read: nothing more comes in but what changes. */
    settled,
    /** What couldn't be read or saved, in words. */
    problems: [
      status?.reason,
      listed.error && `Threads with nothing waiting couldn't be read: ${listed.error}`,
      order.error && `The order wasn't saved. ${order.error}`,
    ].filter((p): p is string => Boolean(p)),
  };
}
