// What the plan page reads: the project's plan files, and the board of the one on screen. Both are
// queries (no topic pushes a file), so they're read again when the engine reports something that can
// change them, when the window comes back to the front, and after every command sent from here.
import type { EntityOf } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useEffect, useMemo, useRef } from "react";
import { useSelector } from "../data/hooks.ts";
import { useThreadsVersion } from "../frame/clock.ts";
import { useThreadTopics } from "../inbox/data.ts";
import { useEngineQuery } from "../project/data.ts";
import { landRunning } from "../receipt/land.ts";
import type { Board } from "./model.ts";

type Thread = EntityOf<"thread">;

/** The project's plans, the likeliest first. Undefined asks for nothing. */
export function usePlans(projectId: ProjectId | undefined) {
  const read = useEngineQuery("plan.list", projectId === undefined ? null : { projectId });
  useReread(read.refresh);
  return read;
}

export function useBoard(projectId: ProjectId, path: string | undefined) {
  const read = useEngineQuery("plan.read", path === undefined ? null : { projectId, path });
  // A first commit lifts what `blocked` says.
  useReread(
    read.refresh,
    useSelector((s) => s.entities.project.get(projectId)?.hasCommit),
  );
  const threads = useLinkedThreads(read.data, read.refresh);
  return { ...read, threads };
}

/** Reads again when threads moved (the sidebar's lists do the same) and when the user comes back. */
function useReread(again: () => void, also?: boolean) {
  const version = `${useThreadsVersion()} ${also}`;
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    again();
  }, [version, again]);
  useEffect(() => {
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [again]);
}

/**
 * The board's threads as the engine last reported them, by task. A Land on its way is followed, since
 * the Desk doesn't move when it ends; when a thread got further than the board knows, the board is
 * read again: only the engine says which column an item is in.
 */
function useLinkedThreads(
  board: Board | undefined,
  again: () => void,
): ReadonlyMap<string, Thread> {
  const live = useSelector((s) => s.entities.thread);
  const threads = useMemo(() => {
    const out = new Map<string, Thread>();
    for (const l of board?.links ?? []) {
      const now = live.get(l.thread.id);
      out.set(l.taskId, now && now.rev > l.thread.rev ? now : l.thread);
    }
    return out;
  }, [board, live]);
  useThreadTopics([...threads.values()].filter((t) => landRunning(t.land)).map((t) => t.id));
  const moved = (board?.links ?? [])
    .flatMap((l) => {
      const now = threads.get(l.taskId);
      return now && far(now) !== far(l.thread) ? [`${now.id} ${far(now)}`] : [];
    })
    .join("\n");
  useEffect(() => {
    if (moved) again();
  }, [moved, again]);
  return threads;
}

/** What decides a link's column. */
const far = (t: Thread) =>
  [t.state, t.review, t.land?.state === "landed", Boolean(t.removedAt)].join(" ");
