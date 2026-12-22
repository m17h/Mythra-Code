// What the client holds about a thread's Done when: its task's criteria, this attempt's verdicts and
// check runs, and the checks behind the commands. Everything comes from the engine's thread, task and
// project topics; each table is read once per change, so a line re-renders only when one of them does.
import { type ClientState, type EntityOf, selectThreadItems } from "@mythra/client";
import type { ProjectId, ThreadId } from "@mythra/protocol";
import { useEffect, useMemo } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { memoBy, useCapability, useTask, useThreadEntity } from "../thread-about/data.ts";
import { type CheckRun, type Criterion, type Standing, standingOf, type Verdict } from "./model.ts";

type Item = EntityOf<"item">;
type Entities = ClientState["entities"];

/** A task's criteria, in the order they were pinned. */
const criteriaOf = memoBy((table: Entities["criterion"], taskId: string): readonly Criterion[] =>
  [...table.values()].filter((c) => c.taskId === taskId && !c.removed),
);
const verdictsOf = memoBy(
  (table: Entities["criterionEvaluation"], threadId: string): readonly Verdict[] =>
    [...table.values()].filter((v) => v.threadId === threadId),
);
/** Every check run the client has for an attempt. */
export const checkRunsOf = memoBy(
  (table: Entities["checkRun"], threadId: string): readonly CheckRun[] =>
    [...table.values()].filter((r) => r.threadId === threadId),
);

/** Where the attempt stands on each criterion of its task. */
export function useStandings(threadId: string): readonly Standing[] {
  const taskId = useThreadEntity(threadId)?.taskId ?? "";
  const criteria = useSelector((s) => criteriaOf(s.entities.criterion, taskId));
  const verdicts = useSelector((s) => verdictsOf(s.entities.criterionEvaluation, threadId));
  const runs = useSelector((s) => checkRunsOf(s.entities.checkRun, threadId));
  const defs = useSelector((s) => s.entities.checkDefinition);
  return useMemo(() => {
    const evidence = { threadId, verdicts, runs, defs, now: new Date() };
    return criteria.map((c) => standingOf(c, evidence));
  }, [criteria, verdicts, runs, defs, threadId]);
}

/** Rows that can hold lines: your messages, the agent's replies, the Work log's commands. */
function holds(item: Item): boolean {
  if (item.type === "user") return item.origin !== "delegated" && item.origin !== "childWake";
  if (item.type === "assistant") return item.text !== "";
  return item.type === "tool" && item.tool === "command";
}

/**
 * The item a criterion's line hangs under: the one it was pinned from, else the thread's first
 * message (it came from another attempt, from a plan, or from nowhere). Null while the pages that
 * would tell aren't loaded.
 */
export function homeOf(s: ClientState, c: Criterion, threadId: string): string | null {
  const from = c.sourceItemId ? s.entities.item.get(c.sourceItemId) : undefined;
  if (from?.threadId === threadId && holds(from)) return from.id;
  const { items, hasMore } = selectThreadItems(s, threadId);
  return hasMore ? null : (items.find((i) => i.type === "user" && holds(i))?.id ?? null);
}

/** The lines that hang under one row, which stands for these items (space-separated ids). */
export function useStandingsAt(threadId: string, itemIds: string): readonly Standing[] {
  const all = useStandings(threadId);
  const here = useSelector((s) =>
    all
      .filter(({ criterion }) => {
        const home = homeOf(s, criterion, threadId);
        return home !== null && itemIds.split(" ").includes(home);
      })
      .map(({ criterion }) => criterion.id)
      .join(" "),
  );
  return useMemo(() => {
    const ids = new Set<string>(here.split(" "));
    return all.filter(({ criterion }) => ids.has(criterion.id));
  }, [all, here]);
}

export interface Offer {
  /** Lines can be read here: a thread of yours, on an engine that serves them. */
  shown: boolean;
  /** Its actions work: the attempt is open and this window may decide. */
  open: boolean;
  /** Something can be pinned: only a Git project's files can prove anything. */
  pins: boolean;
}

export function useOffer(threadId: string): Offer {
  const thread = useThreadEntity(threadId);
  const served = useCapability("criteria");
  const allowed = useCanCall("criteria.signOff");
  const git = useSelector(
    (s) => !!thread && s.entities.project.get(thread.projectId)?.kind === "git",
  );
  const shown = served && !!thread && thread.lineage.kind !== "child";
  const open = shown && allowed && thread.state === "open";
  return { shown, open, pins: open && git };
}

/** What the lines and their dialogs need beside the thread itself: its task, and its checks. */
export function useDoneWhenTopics(threadId: string) {
  const client = useClient();
  const thread = useThreadEntity(threadId as ThreadId);
  const { shown } = useOffer(threadId);
  const projectId = shown ? (thread?.projectId as ProjectId | undefined) : undefined;
  useTask(shown ? thread?.taskId : undefined);
  useEffect(
    () => (projectId ? client.subscribe("project", { projectId }).unsubscribe : undefined),
    [client, projectId],
  );
}
