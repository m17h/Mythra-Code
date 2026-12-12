import { drainTaskDeltas, pinTaskTranscript, useTaskStore } from "../../taskStore";
import { normalizedProjectPath } from "../../paths";
import { activityOrder } from "../../activityKinds";
import { activitySignals } from "../../activityInbox";
import type { ActivityListResult, HostRequest, HostResponse, ThreadsListResult, WireInboxEntry, WireThread } from "../wire";
import { REMOTE_MAX_ROWS, REMOTE_RESULT_BYTES } from "../wire";
import { HostBridge, type HostTransport } from "./bridge";
import { HostCatalog } from "./catalog";
import { HostHistory } from "./history";
import { HostPublishers } from "./publisher";
import { HostWindows, jsonBytes, rowLimit } from "./window";
import { boundedText } from "./projection";
import { HostReadError, currentGrant, idArg, objectArgs, requireThread, requireWorkspace, workspaceAllowed, wireError, type HostSources } from "./scope";
import { isRemoteWorkOperation } from "./workActions";
import type { RemoteWorkAdapter } from "./workTypes";
import { isParityRead } from "./parityActions";
import { HostStudio, isStudioOperation } from "./studio";
import { HostStudioReads, isStudioRead } from "./studioReads";
import { isDomainRead } from "./domainActions";

interface ListPage { workspaceId: string; rows: WireThread[]; offset: number; expires: number }
export class HostDispatcher {
  private lists = new Map<string, ListPage>();
  private pins = new Set<() => void>();
  readonly studio: HostStudio;
  readonly studioReads: HostStudioReads;
  constructor(private readonly sources: HostSources, private readonly catalog: HostCatalog,
    private readonly history: HostHistory, private readonly windows: HostWindows,
    private readonly publishers: HostPublishers, private readonly bridge: HostBridge, private readonly isCurrent: () => boolean,
    private readonly work?: RemoteWorkAdapter, transport?: HostTransport) {
    this.studio = work?.studio ?? new HostStudio(sources, catalog, bridge.generation, isCurrent, transport);
    this.studioReads = work?.studioReads ?? new HostStudioReads(sources, catalog, this.studio, bridge.generation, isCurrent, sources.getStudioReads?.(), transport);
  }
  dispose(): void {
    this.studio.dispose(); this.studioReads.dispose();
    for (const release of this.pins) release();
    this.pins.clear(); this.lists.clear();
  }
  private check(request: HostRequest): void {
    if (!this.isCurrent() || request.generation !== this.bridge.generation) throw new HostReadError("host_unavailable", "The other device is recovering. Try again shortly.");
    currentGrant(this.sources, request.device, request.grant);
  }
  async dispatch(request: HostRequest): Promise<void> {
    let response: HostResponse;
    let subscription: string | undefined;
    let release: (() => void) | undefined;
    try {
      this.check(request);
      const args = objectArgs(request.args);
      let result: HostResponse["result"];
      const isWork = isRemoteWorkOperation(request.op) && (Boolean(this.work) || !isStudioOperation(request.op) && !isStudioRead(request.op));
      if (isWork) {
        if (!this.work) throw new HostReadError("unsupported", "The other device has not enabled remote work yet.");
        result = await this.work.dispatch(request);
      } else if (isStudioOperation(request.op)) {
        result = await this.studio.execute(request) as HostResponse["result"];
      } else if (isStudioRead(request.op)) {
        result = await this.studioReads.execute(request) as HostResponse["result"];
      } else if (request.op === "workspaces.list") {
        result = { workspaces: this.sources.getWorkspaces().filter((workspace) => workspaceAllowed(workspace, request.grant)).slice(0, 256)
          .map((workspace) => { const scheduled = this.sources.getScheduledCounts?.().workspaces[normalizedProjectPath(workspace.path)];
            return { id: workspace.id, name: boundedText(workspace.name, 256), isChat: workspace.isChat === true, pinned: workspace.pinned === true,
              ...(scheduled && (scheduled.newConversations > 0 || scheduled.threadPrompts > 0) ? { scheduled: { newConversations: scheduled.newConversations, threadPrompts: scheduled.threadPrompts } } : {}) }; }) };
      } else if (request.op === "activity.list") {
        result = this.activity(request);
      } else if (request.op === "threads.list") {
        result = await this.list(request, args);
      } else if (request.op === "timeline.read" || request.op === "timeline.subscribe") {
        const threadId = idArg(args.threadId);
        const target = () => {
          this.check(request);
          const thread = this.catalog.thread(threadId);
          if (!thread || !this.catalog.eligible(thread)) throw new HostReadError("thread_unavailable", "This conversation is not available.");
          return requireThread(this.sources, thread, request.grant, this.catalog.ownership());
        };
        const resolved = target();
        this.sources.rememberThread?.(resolved.thread);
        const assertCurrent = () => {
          const current = target();
          if (current.workspace.id !== resolved.workspace.id || current.workspace.path !== resolved.workspace.path) throw new HostReadError("stale_target", "This conversation changed workspaces.");
        };
        release = pinTaskTranscript(threadId);
        this.pins.add(release);
        const historyTarget = { thread: resolved.thread, workspacePath: resolved.workspace.path, assertCurrent };
        if (request.op === "timeline.read") {
          const before = args.before === undefined ? undefined : idArg(args.before);
          const limit = rowLimit(args.limit);
          await this.history.preparePage(historyTarget, this.windows.anchor(threadId, before), limit);
          assertCurrent();
          drainTaskDeltas();
          const task = useTaskStore.getState().tasks[threadId];
          if (!task) throw new HostReadError("thread_unavailable", "This conversation is unavailable.");
          result = this.windows.page(threadId, task, before, limit);
        } else {
          await this.history.ensure(historyTarget);
          assertCurrent();
          subscription = threadId;
          result = this.publishers.subscribe(threadId, request.device, request.grant, {
            epoch: typeof args.epoch === "string" ? args.epoch.slice(0, 128) : undefined,
            needSnapshot: args.needSnapshot !== false,
          });
        }
      } else throw new HostReadError("unsupported", "The other device supports live viewing only.");
      // A grant may be removed after a provider accepted work. Never turn that
      // accepted receipt into a rejected send; the journal remains authoritative.
      if (!isWork || request.op === "folders.browse" || isDomainRead(request.op) || isParityRead(request.op) || request.op === "work.inspect" || request.op === "host.context" || request.op === "files.search") this.check(request);
      else if (!this.isCurrent()) throw new HostReadError("host_unavailable", "The other device is recovering. Try again shortly.");
      if (jsonBytes(result) > REMOTE_RESULT_BYTES) throw new HostReadError("busy", "This page is too large. Request fewer rows.");
      response = { generation: request.generation, requestId: request.requestId, result };
    } catch (reason) {
      response = { generation: request.generation, requestId: request.requestId, error: wireError(reason) };
    }
    try { if (this.isCurrent()) await this.bridge.respond(response); }
    finally { if (release) { release(); this.pins.delete(release); } if (subscription) this.publishers.settle(subscription); }
  }
  /** Never fan a viewer refresh out into provider history reads. Apply the
   * same ownership, workspace and View checks as opening each conversation. */
  private activity(request: HostRequest): ActivityListResult {
    const archived = this.sources.getArchivedThreadIds();
    const known = this.sources.getKnownThreads();
    const links = this.catalog.ownership();
    const candidates = activitySignals().flatMap(({ threadId, kind }) => {
      const thread = known[threadId];
      return thread?.id === threadId && !archived.has(threadId) ? [{ thread, kind }] : [];
    });
    const entries: WireInboxEntry[] = [];
    let bytes = 2048;
    for (const { thread, kind } of candidates.sort(activityOrder)) {
      let target: ReturnType<typeof requireThread>;
      try { target = requireThread(this.sources, thread, request.grant, links); }
      catch { continue; }
      if (entries.length >= REMOTE_MAX_ROWS) return { entries, limited: true };
      const workspace = target.workspace;
      const row = this.catalog.row(thread, workspace.id);
      const entry: WireInboxEntry = {
        kind,
        workspace: { id: workspace.id, name: boundedText(workspace.name, 256), isChat: workspace.isChat === true },
        // Activity never needs prompt excerpts, even for untitled threads.
        thread: {
          id: row.id, workspaceId: workspace.id, title: row.title, preview: "",
          updatedAt: row.updatedAt, provider: row.provider, status: row.status, child: row.child,
          unread: row.unread, waiting: row.waiting,
        },
      };
      bytes += jsonBytes(entry) + 2;
      if (bytes > REMOTE_RESULT_BYTES) return { entries, limited: true };
      entries.push(entry);
    }
    return { entries, limited: false };
  }
  private async list(request: HostRequest, args: Record<string, unknown>): Promise<ThreadsListResult> {
    const workspaceId = idArg(args.workspaceId);
    const workspace = requireWorkspace(this.sources, workspaceId, request.grant);
    const limit = rowLimit(args.limit);
    let rows: WireThread[];
    let offset = 0;
    if (args.cursor !== undefined) {
      const page = this.lists.get(idArg(args.cursor));
      if (!page || page.workspaceId !== workspaceId || page.expires < Date.now()) throw new HostReadError("stale_target", "This thread list expired. Refresh it.");
      rows = page.rows;
      offset = page.offset;
    } else {
      const threads = await this.catalog.list(workspace);
      this.check(request);
      requireWorkspace(this.sources, workspaceId, request.grant);
      rows = threads.map((thread) => this.catalog.row(thread, workspaceId));
    }
    const allowed = rows.slice(offset).filter((row) => {
      const thread = this.catalog.thread(row.id);
      if (!thread || !this.catalog.eligible(thread)) return false;
      try { return requireThread(this.sources, thread, request.grant, this.catalog.ownership()).workspace.id === workspaceId; } catch { return false; }
    });
    const threads: WireThread[] = [];
    let bytes = 2048;
    for (const row of allowed.slice(0, limit)) {
      const size = jsonBytes(row) + 2;
      if (bytes + size > REMOTE_RESULT_BYTES) break;
      threads.push(row);
      bytes += size;
    }
    if (!threads.length && allowed.length) throw new HostReadError("busy", "This thread list is too large.");
    if (allowed.length <= threads.length) return { threads };
    for (const [key, page] of this.lists) if (page.expires < Date.now()) this.lists.delete(key);
    while (this.lists.size >= 128) this.lists.delete(this.lists.keys().next().value!);
    const cursor = crypto.randomUUID();
    this.lists.set(cursor, { workspaceId, rows: allowed, offset: threads.length, expires: Date.now() + 5 * 60_000 });
    return { threads, cursor };
  }
}
