// The timeline's data: rows from the thread's items, turns and child tasks, plus the thread's own
// activity for the live line. Reads only what the engine reported.
import { type ClientState, type EntityOf, selectChildren, selectThread } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useMemo, useRef } from "react";
import { useSelector, useTranscript } from "../data/hooks.ts";
import { useLaunches } from "../thread-about/data.ts";
import { buildRows, type Row, type Turn } from "./rows.ts";

type TurnTable = ClientState["entities"]["turn"];

const turnsByThread = new WeakMap<TurnTable, Map<string, Map<string, Turn>>>();

/** The thread's turns by id; the same Map while the turn table is unchanged. */
function threadTurns(table: TurnTable, threadId: string): Map<string, Turn> {
  let byThread = turnsByThread.get(table);
  if (!byThread) {
    byThread = new Map();
    turnsByThread.set(table, byThread);
  }
  let turns = byThread.get(threadId);
  if (!turns) {
    turns = new Map();
    for (const t of table.values()) if (t.threadId === threadId) turns.set(t.id, t);
    byThread.set(threadId, turns);
  }
  return turns;
}

export function useTimeline(threadId: ThreadId) {
  const transcript = useTranscript(threadId);
  const turnTable = useSelector((s) => s.entities.turn);
  const children = useSelector((s) => selectChildren(s, threadId));
  const thread = useSelector((s) => selectThread(s, threadId));
  const { launches } = useLaunches(threadId);
  const previous = useRef<ReadonlyMap<string, Row>>(new Map());
  const { items } = transcript;

  const turns = threadTurns(turnTable, threadId);
  const rows = useMemo(() => {
    const next = buildRows({ items, turns, children, launches }, previous.current);
    previous.current = new Map(next.map((r) => [r.key, r]));
    return next;
  }, [items, turns, children, launches]);

  const activeTurn = thread?.activeTurnId ? turns.get(thread.activeTurnId) : undefined;
  return { ...transcript, rows, thread, activeTurn, childCount: countAtWork(children) };
}

const AT_WORK: ReadonlySet<string> = new Set([
  "queued",
  "starting",
  "running",
  "waitingChildren",
  "blocked",
  "awaitingLaunchApproval",
]);

function countAtWork(children: readonly EntityOf<"childTask">[]): number {
  let n = 0;
  for (const c of children) if (AT_WORK.has(c.status)) n++;
  return n;
}
