// The step that writes a thread that doesn't exist yet, shared by everything that makes one:
// `thread.create`, a sub-agent (C1), an agent's launched thread and another attempt.
import type {
  Binding,
  Checkout,
  Project,
  ProjectId,
  Task,
  TaskId,
  Thread,
  ThreadId,
  ThreadLineage,
  ThreadTitleSource,
} from "@mythra/protocol";
import { FREE_LEASE } from "../lifecycle/lease.ts";
import type { EngineCore } from "./core.ts";
import { leaseView } from "./leases.ts";
import { ThreadStep } from "./view.ts";

/** A worktree's row before `setupWorktree` makes the folder, after the commit. */
export function pendingWorktree(core: EngineCore, projectId: ProjectId, at: string): Checkout {
  const id = core.ports.ids.next("CheckoutId");
  return {
    id,
    rev: 0,
    projectId,
    kind: "worktree",
    path: "",
    identity: `pending:${id}`,
    setup: "pending",
    lease: leaseView(FREE_LEASE),
    createdAt: at,
  };
}

interface NewThread {
  id: ThreadId;
  project: Project;
  /** Its task: a new one, written with it, or the ID of the one it's another attempt at. */
  task: Task | TaskId;
  /** The attempt's letter: "A", unless the task has attempts already. */
  label?: string;
  title: string;
  titleSource?: ThreadTitleSource;
  binding: Binding;
  checkout: Checkout | null;
  /** The checkout is new too, and written with it. */
  newCheckout: boolean;
  lineage: ThreadLineage;
  at: string;
}

/**
 * The thread, with its task and its checkout when they're new, uncommitted: the caller adds the
 * turn.
 */
export function newThreadStep(core: EngineCore, o: NewThread): ThreadStep {
  const { ids } = core.ports;
  const thread: Thread = {
    id: o.id,
    rev: 0,
    projectId: o.project.id,
    taskId: typeof o.task === "string" ? o.task : o.task.id,
    label: o.label ?? "A",
    title: o.title,
    ...(o.titleSource ? { titleSource: o.titleSource } : {}),
    binding: o.binding,
    checkoutId: o.checkout?.id ?? null,
    lineage: o.lineage,
    state: "open",
    review: "unreviewed",
    activity: "idle",
    hold: null,
    activeTurnId: null,
    latestReceiptId: null,
    createdAt: o.at,
    updatedAt: o.at,
  };
  const view = {
    thread,
    project: o.project,
    checkout: o.checkout,
    activeTurn: null,
    requests: [],
    queue: [],
    latestTurn: null,
  };
  const env = { hostId: core.hostId, next: ids.next.bind(ids) };
  const s = new ThreadStep({ view, maxItemSeq: 0, maxTurnSeq: 0 }, env, o.at, true);
  if (o.newCheckout && o.checkout) s.create("checkout", o.checkout);
  if (typeof o.task !== "string") s.create("task", o.task);
  return s;
}

/** A brief's first line, as the title of the thread it starts. */
export function briefTitle(brief: string, whenEmpty: string): string {
  const line =
    brief
      .split(/\r?\n/)
      .find((l) => l.trim() !== "")
      ?.trim() ?? whenEmpty;
  return line.length > 80 ? `${line.slice(0, 77)}…` : line;
}
