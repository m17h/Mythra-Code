/**
 * One gate per provider subscription. Subscribe before discovery, hold only
 * affected threads during replay, then drain live deliveries through the same
 * sequence check. No prompts, tools or approval answers are ever reissued.
 */
import { useTaskStore } from "../taskStore";
import { loadLocalTranscriptPage, type LocalTranscriptPage, type LocalTranscriptProvider } from "../localTranscriptPersistence";
import { claudeStreamResume, restoreClaudeStream, type ClaudeEventContext } from "../claudeEvents";
import { cursorStreamResume, restoreCursorStream, type CursorEventContext } from "../cursorEvents";
import { restoreCursorTurnOwner } from "../cursorTurnOwnership";
import type { CursorEvent, CursorTurnState } from "../cursor";
import type { Thread } from "../../types";
import type { EngineHost } from "./host";
import type { ProviderJournalPosition } from "./protocol";
import { journalPositionOf, readProviderJournal } from "./providerJournal";

export interface ProviderResume extends ProviderJournalPosition {
  turnId: string;
  claude?: ReturnType<typeof claudeStreamResume>;
  cursor?: ReturnType<typeof cursorStreamResume>;
}

type Provider = LocalTranscriptProvider;
type Context = ClaudeEventContext | CursorEventContext;
type Event = CursorEvent; // The additional Cursor startRequestId is optional.
type Delivery = (event: Event) => void;
type Position = ProviderJournalPosition & { turnId: string };
const applied = new Map<string, Position>();
interface JournalReader {
  start(): Promise<void>;
  wait(id: string, requireOwnership?: boolean): Promise<void>;
  catchUp(id: string, turnId: string): Promise<void>;
  accept: Delivery;
  dispose(): void;
}

export interface RecoveryContext {
  /** Returning false means this conversation was removed during the read. */
  onRecoveredThread?: (thread: Thread) => boolean;
}

const readers = new Map<Provider, JournalReader>();
const failedReads = new Set<string>();
const keyFor = (provider: Provider, id: string) => provider + "\0" + id;
const MAX_BUFFER = 4096;

export function providerResume(provider: Provider, id: string, turnId?: string): ProviderResume | undefined {
  if (failedReads.has(keyFor(provider, id))) {
    throw new Error("Saved history was unavailable during recovery. Reload Mythra Code before saving this conversation.");
  }
  const position = applied.get(keyFor(provider, id));
  if (!turnId || position?.turnId !== turnId) return;
  return provider === "claude"
    ? { ...position, claude: claudeStreamResume(id, turnId) }
    : { ...position, cursor: cursorStreamResume(id, turnId) };
}

export async function waitForProviderRecovery(provider: Provider, threadId: string, requireOwnership = false): Promise<void> {
  const reader = readers.get(provider);
  if (!reader && requireOwnership) throw new Error("The conversation is disconnected.");
  await reader?.wait(threadId, requireOwnership);
}

export async function recoverMissedOutput(provider: Provider, id: string, turnId: string): Promise<void> {
  await readers.get(provider)?.catchUp(id, turnId);
}

const interactive = (event: Event) =>
  ["control_request", "permission_request", "cursor_request"].includes(String(event.message.type));

export function createJournalIntake(provider: Provider, host: EngineHost, context: () => Context & RecoveryContext, route: Delivery): JournalReader {
  const held = new Map<string, Event[]>();
  const jobs = new Map<string, Promise<void>>();
  const key = (id: string) => keyFor(provider, id);
  const current = (id: string) => useTaskStore.getState().tasks[id];
  let disposed = false;
  let discovering = true;
  let discoveryFailed = false;
  const failed = new Set<string>();
  let discovered: () => void;
  const initial = new Promise<void>((resolve) => { discovered = resolve; });
  const invoke: EngineHost["invoke"] = host.invoke.bind(host);

  function remember(id: string, turnId: string, stamp: ProviderJournalPosition) {
    applied.delete(key(id));
    applied.set(key(id), { ...stamp, turnId });
    // Keep recent completed positions for late deliveries. Never evict a
    // running turn's cursor just because many unrelated turns completed.
    if (applied.size > 512) {
      for (const candidate of applied.keys()) {
        if (candidate === key(id) || current(candidate.slice(candidate.indexOf("\0") + 1))?.activeTurnId) continue;
        applied.delete(candidate);
        break;
      }
    }
  }

  function warn(id: string, turnId: string) {
    const task = current(id);
    if (!task || task.activeTurnId !== turnId) return;
    const warningId = "provider-gap-" + turnId;
    if (task.activities.some((row) => row.id === warningId)) return;
    useTaskStore.getState().upsertActivity(id, {
      id: warningId, turnId, kind: "warning", title: "Some earlier output could not be recovered",
      detail: "The local event history no longer covers the interruption. Review the saved conversation and changes before continuing.",
    });
    context().onTranscriptChanged(id);
  }

  function apply(event: Event, replay = false) {
    const { threadId: id, turnId } = event;
    const stamp = journalPositionOf(event);
    const previous = applied.get(key(id));
    if (stamp && previous?.journalEpoch === stamp.journalEpoch && stamp.journalSeq <= previous.journalSeq) return;
    // A historical request may already have been answered. Reconstruct pending
    // requests from the native process separately, after output replay.
    const duplicateRequest = interactive(event) && current(id)?.approvals.some((approval) =>
      approval.id === (event.message.request_id ?? event.message.requestId) && approval.params.turnId === turnId);
    if (!duplicateRequest && (!replay || !interactive(event))) route(event);
    if (stamp) remember(id, turnId, stamp);
  }

  function owns(id: string, turnId: string) {
    const task = current(id);
    return !disposed && task?.activeTurnId === turnId && !task.pendingNativeActivationId
      && (task.status === "starting" || task.status === "running");
  }

  async function pending(id: string, turnId: string, startRequestId?: string) {
    if (!owns(id, turnId)) return;
    if (provider === "cursor" && !startRequestId) {
      const owner = await invoke<CursorTurnState | null>("cursor_turn_state", { threadId: id });
      if (!owns(id, turnId) || owner?.turnId !== turnId || owner.phase === "completed" || owner.phase === "stopping") return;
      startRequestId = owner.startRequestId;
    }
    const before = current(id)?.approvals;
    const requests = await invoke<Event["message"][]>("provider_journal_requests", { provider, threadId: id, turnId });
    // Never reopen a request if someone interacted with this thread while
    // the native snapshot was in flight. The next health pass can retry.
    if (!owns(id, turnId) || before !== current(id)?.approvals) return;
    for (const message of requests) {
      const requestId = message.request_id ?? message.requestId;
      if ((typeof requestId !== "number" && typeof requestId !== "string")
        || current(id)?.approvals.some((a) => a.id === requestId)) continue;
      route({ threadId: id, turnId, startRequestId, message });
    }
  }

  async function replay(id: string, turnId: string, startRequestId?: string) {
    let after = applied.get(key(id));
    let end: number | undefined;
    while (owns(id, turnId)) {
      const page = await readProviderJournal(id, {
        after: after && { epoch: after.journalEpoch, seq: after.journalSeq },
      }, invoke);
      if (!page || !owns(id, turnId)) break;
      end ??= page.lastSeq; // catch the watermark once, then hand back to live events
      if (after && (page.epoch !== after.journalEpoch || after.journalSeq > page.lastSeq)) {
        warn(id, turnId);
        break;
      }
      if (page.truncated) warn(id, turnId);
      if (!page.entries.length) break;
      for (const entry of page.entries) {
        if (entry.seq > end || !owns(id, turnId)) break;
        if (entry.event !== provider + "-event" || entry.payload.threadId !== id
          || entry.payload.journalEpoch !== page.epoch || entry.payload.journalSeq !== entry.seq) {
          warn(id, turnId);
          return;
        }
        // Without a saved stamp the ring can include earlier turns. The
        // native owner and the unfinished transcript must both agree.
        if (entry.payload.turnId === turnId) apply(entry.payload, true);
      }
      const last = page.entries.at(-1)!.seq;
      if (last >= end) break;
      after = { journalEpoch: page.epoch, journalSeq: last, turnId };
    }
    await pending(id, turnId, startRequestId);
  }

  async function restore(id: string, turnId: string) {
    const prior = current(id);
    if (prior?.pendingNativeActivationId || prior?.lastCompletedTurnId === turnId
      || (prior?.activeTurnId && prior.activeTurnId !== turnId)
      || (prior?.status === "starting" && !prior.activeTurnId)) return;
    if (prior?.activeTurnId === turnId && applied.get(key(id))?.turnId === turnId) {
      await replay(id, turnId);
      return;
    }
    // No partial task created by a newly attached listener can overwrite a
    // previously unseen transcript if its durable read failed.
    let page: LocalTranscriptPage | null;
    let owner: CursorTurnState | null;
    try {
      page = await loadLocalTranscriptPage<LocalTranscriptPage>(provider, id);
      if (disposed) return;
      if (!page || page.thread.id !== id || page.thread.modelProvider !== provider) {
        throw new Error("The interrupted conversation could not be loaded.");
      }
      owner = await invoke<CursorTurnState | null>(provider + "_turn_state", { threadId: id });
    } catch (reason) {
      if (!disposed) failedReads.add(key(id));
      throw reason;
    }
    if (disposed || context().onRecoveredThread?.(page.thread) === false) return;
    failedReads.delete(key(id));
    if (owner && owner.turnId !== turnId) return;
    const saved = page.resume?.turnId === turnId && journalPositionOf(page.resume) ? page.resume : undefined;
    const task = current(id);
    if (task?.pendingNativeActivationId || task?.lastCompletedTurnId === turnId
      || (task?.activeTurnId && task.activeTurnId !== turnId)
      || (task?.status === "starting" && !task.activeTurnId) || task?.transcriptDirty
      || task?.status === "interrupted" || task?.status === "error") return;
    // Even when the owner vanished during discovery, install its existing
    // history before letting any newly arrived events schedule a write.
    const store = useTaskStore.getState();
    store.hydrateTask(id, page.messages, page.activities, context().bindingFor(id) ?? page.thread.cwd,
      task?.history.paginated ? task.history : {
        nextCursor: page.nextCursor, hasMore: Boolean(page.nextCursor), loading: false, paginated: true,
      }, undefined, { source: "local", preserveUnread: true });
    if ((!owner && !saved) || owner?.phase === "stopping") return;
    const rows = [...page.messages, ...page.activities].filter((row) => row.turnId === turnId);
    if (rows.some((row) => !("role" in row && row.role === "user")
      && ["completed", "interrupted", "failed"].includes(row.turnStatus ?? ""))) return;
    if (provider === "cursor") {
      // A completed native process can have its terminal event waiting in
      // the journal. Let that event settle the exact identity once.
      if (!owner) return;
      const restored = restoreCursorTurnOwner(id, turnId, owner.startRequestId, "running");
      if (!restored.restored || restored.settled || restored.stopped) return;
    }
    if (!store.setActiveTurn(id, turnId)) return;
    store.setTaskStatus(id, "running");
    if (provider === "claude") restoreClaudeStream(id, turnId, saved?.claude);
    else {
      restoreCursorStream(id, turnId, saved?.cursor);
      const session = owner?.cursorSessionId || page.cursorSessionId;
      if (session) (context() as CursorEventContext).onSessionIdentified?.(id, session, turnId, owner?.startRequestId);
    }
    if (saved) remember(id, turnId, { journalEpoch: saved.journalEpoch, journalSeq: saved.journalSeq });
    else if (rows.some((row) => !("role" in row && row.role === "user"))) {
      // An older build or an external edit saved work with no applied
      // sequence. Replaying from zero could duplicate text or usage.
      warn(id, turnId);
      await pending(id, turnId, owner?.startRequestId);
      return;
    }
    await replay(id, turnId, owner?.startRequestId);
  }

  function drain(id: string) {
    const events = held.get(id);
    held.delete(id);
    if (disposed || !events) return;
    for (const event of events) apply(event);
  }

  function run(id: string, job: () => Promise<void>): Promise<void> {
    const existing = jobs.get(id);
    if (existing) return existing;
    const work = job().then(() => { failed.delete(id); }).catch(() => {
      failed.add(id);
      if (!disposed) context().onError("Some provider output could not be recovered. Reopen the conversation to review the saved history.");
    }).finally(() => {
      jobs.delete(id);
      drain(id);
    });
    jobs.set(id, work);
    return work;
  }

  function accept(event: Event) {
    if (disposed) return;
    const { threadId: id, turnId } = event;
    const previous = applied.get(key(id));
    const stamp = journalPositionOf(event);
    const gap = previous && stamp && previous.journalEpoch === stamp.journalEpoch
      && stamp.journalSeq > previous.journalSeq + 1 && owns(id, turnId);
    if (!discovering && !jobs.has(id) && !gap) {
      apply(event);
      return;
    }
    const queue = held.get(id) ?? [];
    if (queue.length >= MAX_BUFFER) {
      warn(id, turnId);
      queue.shift();
    }
    queue.push(event);
    held.set(id, queue);
    if (!discovering && !jobs.has(id)) void run(id, () => replay(id, turnId));
  }

  const reader: JournalReader = {
    accept,
    async start() {
      try {
        const owners = await invoke<Record<string, string>>("provider_journal_candidates", { provider });
        if (disposed) return;
        for (const [id, turnId] of Object.entries(owners)) void run(id, () => restore(id, turnId));
      } catch {
        discoveryFailed = true;
        // Older native bridges have no journal. Keep ordinary live delivery.
      } finally {
        discovering = false;
        for (const id of held.keys()) if (!jobs.has(id)) drain(id);
        discovered();
      }
    },
    async wait(id: string, requireOwnership = false) {
      await initial;
      await jobs.get(id);
      if (requireOwnership && (disposed || discoveryFailed || failed.has(id) || failedReads.has(key(id)))) {
        throw new Error("Reopen Mythra Code to recover the last run before sending follow-ups.");
      }
    },
    async catchUp(id: string, turnId: string) {
      await reader.wait(id);
      if (!owns(id, turnId)) return;
      const position = applied.get(key(id));
      const task = current(id);
      const noOutput = !task?.activities.some((entry) => entry.turnId === turnId)
        && !task?.messages.some((entry) => entry.turnId === turnId && entry.role === "assistant");
      if (position?.turnId === turnId || noOutput) await run(id, () => replay(id, turnId));
      else await pending(id, turnId);
    },
    dispose() {
      disposed = true;
      held.clear();
      discovered();
      if (readers.get(provider) === reader) readers.delete(provider);
    },
  };
  readers.set(provider, reader);
  return reader;
}
