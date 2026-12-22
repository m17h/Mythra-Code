// The fake engine's data: entity tables, topic snapshots built from them, and which topic a change
// belongs to (protocol.md §3.4, §5.7 linkage).
import { type DeltaOpInput, type EntityType, TOPICS, type TopicRef } from "@mythra/protocol";
import { entityIdOf } from "../src/store.ts";
import {
  makeEngineStatus,
  makeRelayStatus,
  makeSettings,
  makeUsageSummary,
  TEST_HOST_ID,
} from "./builders.ts";

/** One committed change: the wire op, plus the entity it touched (the old value for a remove). */
export interface Change {
  op: DeltaOpInput | Record<string, unknown>;
  type?: EntityType;
  value?: unknown;
}

type Row = Record<string, unknown>;

const SINGLETONS: ReadonlySet<string> = new Set([
  "engine",
  "settings",
  "usageSummary",
  "relayStatus",
  "diskUsage",
  "githubStatus",
  "programUpdates",
]);
const OUTPUT_TAIL = 256 * 1024;

export class World {
  readonly hostId: string;
  private readonly tables = new Map<string, Map<string, Row>>();
  /** Output streams: info plus everything written. */
  readonly outputs = new Map<string, { info: Row; data: string }>();

  constructor(hostId = TEST_HOST_ID) {
    this.hostId = hostId;
  }

  /** The id this world keys an entity by (the client's store id). */
  storeId(type: EntityType, value: unknown): string {
    return entityIdOf(type, value);
  }

  /** The id the engine puts in `EntityRef.id` (protocol NOTES.md). */
  refId(type: EntityType, value: unknown): string {
    return SINGLETONS.has(type) ? this.hostId : entityIdOf(type, value);
  }

  get(type: string, id: string): Row | undefined {
    return this.tables.get(type)?.get(id);
  }

  list(type: string): Row[] {
    return [...(this.tables.get(type)?.values() ?? [])];
  }

  set(type: string, id: string, value: Row): void {
    const t = this.tables.get(type) ?? new Map<string, Row>();
    this.tables.set(type, t);
    t.set(id, value);
  }

  delete(type: string, id: string): Row | undefined {
    const old = this.get(type, id);
    this.tables.get(type)?.delete(id);
    return old;
  }

  /** The topic snapshot, or null when its root entity doesn't exist (→ NOT_FOUND). */
  snapshot(ref: TopicRef): unknown {
    const p = ref as Record<string, string>;
    switch (ref.topic) {
      case "engine":
        return { engine: this.get("engine", "_") ?? makeEngineStatus() };
      case "providers":
        return { providers: this.list("provider") };
      case "projects":
        return { projects: this.list("project") };
      case "desk":
        return { entries: this.list("deskEntry") };
      case "usage":
        return {
          summary: this.get("usageSummary", "_") ?? makeUsageSummary(),
          budgets: this.list("budget"),
          limits: this.list("providerLimit"),
        };
      case "settings":
        return { settings: this.get("settings", "_") ?? makeSettings() };
      case "relay":
        return { status: this.get("relayStatus", "_") ?? makeRelayStatus() };
      case "disk": {
        const usage = this.get("diskUsage", "_");
        return usage ? { usage } : null;
      }
      case "github": {
        const status = this.get("githubStatus", "_");
        return status ? { status } : null;
      }
      case "updates": {
        const updates = this.get("programUpdates", "_");
        return updates ? { updates } : null;
      }
      case "thread":
        return this.threadSnapshot(String(p.threadId));
      case "agents":
        return this.agentsSnapshot();
      case "project":
        return this.projectSnapshot(String(p.projectId));
      case "task":
        return this.taskSnapshot(String(p.taskId));
      case "output": {
        const out = this.outputs.get(String(p.outputId));
        if (!out) return null;
        const tailOffset = Math.max(0, out.data.length - OUTPUT_TAIL);
        return { output: out.info, tail: out.data.slice(tailOffset), tailOffset };
      }
      default:
        return null;
    }
  }

  /** Whether `change` goes to a subscription on `ref`. */
  inTopic(ref: TopicRef, change: Change): boolean {
    const p = ref as Record<string, string>;
    const topic = ref.topic as keyof typeof TOPICS;
    const op = change.op as Row;
    if (op.op === "text") {
      return ref.topic === "thread" && (change.value as Row)?.threadId === p.threadId;
    }
    if (op.op === "output") return ref.topic === "output" && op.outputId === p.outputId;
    const type = change.type;
    const v = (change.value ?? {}) as Row;
    if (!type || !(TOPICS[topic].entityTypes as readonly string[]).includes(type)) return false;
    switch (ref.topic) {
      case "thread":
        return this.inThread(type, v, String(p.threadId));
      case "project":
        return type === "project" ? v.id === p.projectId : v.projectId === p.projectId;
      case "task":
        return this.inTask(type, v, String(p.taskId));
      case "output":
        return v.outputId === p.outputId;
      case "agents":
        return type === "childTask" || this.agentThreadIds().has(String(v.id));
      default:
        return true;
    }
  }

  private inThread(type: string, v: Row, threadId: string): boolean {
    switch (type) {
      case "thread":
        return v.id === threadId;
      case "childTask":
        return (
          v.parentThreadId === threadId ||
          v.rootThreadId === threadId ||
          v.childThreadId === threadId
        );
      case "checkout":
        return this.get("thread", threadId)?.checkoutId === v.id;
      case "followUp":
        return v.ownerThreadId === threadId || v.threadId === threadId;
      case "threadLaunch":
        return v.launcherThreadId === threadId || v.threadId === threadId;
      default:
        return v.threadId === threadId;
    }
  }

  private inTask(type: string, v: Row, taskId: string): boolean {
    if (type === "task") return v.id === taskId;
    if (type === "criterionEvaluation") {
      return this.get("criterion", String(v.criterionId))?.taskId === taskId;
    }
    if (type === "checkRun") return this.get("thread", String(v.threadId))?.taskId === taskId;
    return v.taskId === taskId;
  }

  /** Every child task (the fake keeps no finished-turn rule), and the threads they link. */
  private agentsSnapshot(): unknown {
    const ids = this.agentThreadIds();
    return {
      children: this.list("childTask"),
      threads: this.list("thread").filter((t) => ids.has(String(t.id))),
    };
  }

  private agentThreadIds(): Set<string> {
    const ids = new Set<string>();
    for (const c of this.list("childTask")) {
      ids.add(String(c.parentThreadId));
      ids.add(String(c.childThreadId));
    }
    return ids;
  }

  private threadSnapshot(threadId: string): unknown {
    const thread = this.get("thread", threadId);
    if (!thread) return null;
    const of = (type: string) => this.list(type).filter((v) => this.inThread(type, v, threadId));
    const items = of("item").sort((a, b) => Number(a.seq) - Number(b.seq));
    const children = this.list("childTask");
    const ref = (type: string, id: unknown) =>
      typeof id === "string" ? (this.get(type, id) ?? null) : null;
    return {
      thread,
      turns: of("turn"),
      queue: of("queueEntry").sort((a, b) => Number(a.position) - Number(b.position)),
      requests: of("request").filter((r) => r.state === "open" || r.state === "claimed"),
      items: items.slice(-100),
      itemsHasMore: items.length > 100,
      draft: this.get("draft", threadId) ?? null,
      checkout: ref("checkout", thread.checkoutId),
      latestReceipt: ref("receipt", thread.latestReceiptId),
      checkRuns: of("checkRun"),
      children: children.filter(
        (c) =>
          c.childThreadId !== threadId &&
          (c.parentThreadId === threadId || c.rootThreadId === threadId),
      ),
      parent: children.find((c) => c.childThreadId === threadId) ?? null,
      followUps: of("followUp"),
      launches: of("threadLaunch").filter((l) => l.launcherThreadId === threadId),
      launchedBy: of("threadLaunch").find((l) => l.threadId === threadId) ?? null,
      runSessions: of("runSession"),
      terminals: of("terminal"),
    };
  }

  private projectSnapshot(projectId: string): unknown {
    const project = this.get("project", projectId);
    if (!project) return null;
    const mine = (type: string) => this.list(type).filter((v) => v.projectId === projectId);
    return {
      project,
      checks: mine("checkDefinition"),
      checkouts: mine("checkout"),
      runConfig: this.get("runConfig", projectId) ?? {
        projectId,
        run: null,
        beforeEachRun: null,
      },
      runFind: mine("runFind").at(-1) ?? null,
    };
  }

  private taskSnapshot(taskId: string): unknown {
    const task = this.get("task", taskId);
    if (!task) return null;
    const of = (type: string) => this.list(type).filter((v) => this.inTask(type, v, taskId));
    return {
      task,
      criteria: of("criterion"),
      evaluations: of("criterionEvaluation"),
      threads: of("thread"),
      receipts: of("receipt"),
      checkRuns: of("checkRun"),
      findings: of("finding"),
      reviewRuns: of("reviewRun"),
    };
  }

  /** `thread.items`: the page of up to `limit` items before `beforeSeq`, oldest first. */
  itemsPage(threadId: string, beforeSeq?: number, limit = 100) {
    const all = this.list("item")
      .filter((i) => i.threadId === threadId)
      .filter((i) => beforeSeq === undefined || Number(i.seq) < beforeSeq)
      .sort((a, b) => Number(a.seq) - Number(b.seq));
    return this.withTurns(all.slice(-limit), all.length > limit);
  }

  /** `thread.items` with `itemIds`. */
  itemsById(threadId: string, ids: readonly string[]) {
    const items = this.list("item").filter(
      (i) => i.threadId === threadId && ids.includes(String(i.id)),
    );
    return this.withTurns(items, false);
  }

  private withTurns(items: Row[], hasMore: boolean) {
    const of = new Set(items.map((i) => i.turnId));
    return { items, hasMore, turns: this.list("turn").filter((t) => of.has(t.id)) };
  }
}
