// The step that writes a thread that doesn't exist yet, shared by everything that makes one:
// `thread.create`, a sub-agent (C1) and an agent's launched thread.
import type {
  Binding,
  Checkout,
  Project,
  ProjectId,
  Task,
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
  /** Written with it. */
  task: Task;
  title: string;
  titleSource?: ThreadTitleSource;
  binding: Binding;
  checkout: Checkout | null;
  /** The checkout is new too, and written with it. */
  newCheckout: boolean;
  lineage: ThreadLineage;
  at: string;
}

/** Its task, its checkout when new, and the thread itself, uncommitted: the caller adds the turn. */
export function newThreadStep(core: EngineCore, o: NewThread): ThreadStep {
  const { ids } = core.ports;
  const thread: Thread = {
    id: o.id,
    rev: 0,
    projectId: o.project.id,
    taskId: o.task.id,
    label: "A",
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
  s.create("task", o.task);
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
