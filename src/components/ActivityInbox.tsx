import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, CircleAlert, CircleCheck, CirclePause, CircleStop, Clock3, Hand, Inbox, MessageSquare, RefreshCw, Search, X } from "lucide-react";
import { PixelStatus } from "./ui/PixelStatus";
import type { ArchivedThread, Project, Thread } from "../types";
import { isTopModalLayer, useModalFocus } from "../hooks/useModalFocus";
import { activitySignals } from "../lib/activityInbox";
import { activityOrder, type ActivityKind } from "../lib/activityKinds";
import { useTaskStore } from "../lib/taskStore";
import { normalizedProjectPath } from "../lib/paths";
import { isSubAgentThread } from "../lib/threadList";
import { ownershipRootIds, type OwnershipLinks } from "../lib/nativeAgentLinks";
import { LOCAL_MACHINE, machineSwitchGeneration, switchMachine } from "../lib/remote/activeMachine";
import { useRemoteDevices } from "../lib/remote/devices";
import { readRemoteActivity, selectRemoteActivity, useRemoteStore } from "../lib/remote/remoteStore";
import { setNewThreadTarget } from "../lib/remote/outbox";
import { viewerErrorCode } from "../lib/remote/viewerBridge";
import type { ActivityListResult } from "../lib/remote/wire";
import "./ActivityInbox.css";

const filters = { all: "All", attention: "Needs you", live: "In progress", ended: "Finished" } as const;
type Filter = keyof typeof filters;
const display: Record<ActivityKind, { group: Exclude<Filter, "all">; label: string; icon: typeof Inbox | null }> = {
  approval: { group: "attention", label: "Needs approval", icon: Hand },
  question: { group: "attention", label: "Needs an answer", icon: MessageSquare },
  unknown: { group: "attention", label: "Status unknown", icon: CircleAlert },
  paused: { group: "attention", label: "Paused", icon: CirclePause },
  failed: { group: "attention", label: "Failed", icon: CircleAlert },
  delivery: { group: "attention", label: "Send failed", icon: CircleAlert },
  starting: { group: "live", label: "Starting", icon: null },
  working: { group: "live", label: "Working", icon: null },
  waiting: { group: "live", label: "Waiting for agents", icon: Clock3 },
  review: { group: "ended", label: "Unread result", icon: CircleCheck },
  completed: { group: "ended", label: "Completed", icon: CircleCheck },
  stopped: { group: "ended", label: "Stopped", icon: CircleStop },
};

interface InboxRow {
  device: string;
  machine: string;
  workspace: Pick<Project, "id" | "name">;
  thread: { id: string; title: string; updatedAt: number; child?: boolean };
  kind: ActivityKind;
}
interface Props {
  localName: string;
  projects: readonly Project[];
  chat: Project | null;
  known: Readonly<Record<string, Thread>>;
  bindings: Readonly<Record<string, string>>;
  archived: readonly ArchivedThread[];
  links: OwnershipLinks;
  onLocal: (workspaceId: string, threadId: string) => void;
  onClose: () => void;
}

type DeviceResult = ActivityListResult | "unsupported" | "unavailable";
function useDeviceActivity(devices: string, refresh: number) {
  const [results, setResults] = useState<Record<string, DeviceResult>>({});
  useEffect(() => {
    let disposed = false;
    const timers = new Set<number>();
    setResults({});
    // Each peer has its own clock. A slow peer cannot stall the others or
    // start a second request before its previous response arrives.
    const read = async (device: string) => {
      if (disposed) return;
      if (!document.hidden) {
        let result: DeviceResult;
        try { result = await readRemoteActivity(device); }
        catch (reason) { result = viewerErrorCode(reason) === "unsupported" ? "unsupported" : "unavailable"; }
        if (disposed) return;
        setResults((current) => ({ ...current, [device]: result }));
        if (result === "unsupported") return;
      }
      const timer = window.setTimeout(() => { timers.delete(timer); void read(device); }, 6_000);
      timers.add(timer);
    };
    for (const device of devices.split(",").filter(Boolean)) void read(device);
    return () => { disposed = true; for (const timer of timers) window.clearTimeout(timer); };
  }, [devices, refresh]);
  return results;
}

export default function ActivityInbox({ localName, projects, chat, known, bindings, archived, links, onLocal, onClose }: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState<string | null>(null);
  useModalFocus(dialog, true, { onEscape: onClose });
  const snapshot = useRemoteDevices((state) => state.snapshot);
  const peers = snapshot?.devices.filter((device) => device.canView && device.state === "connected" && device.viewing) ?? [];
  const liveDevices = useRemoteStore((state) => peers.filter((peer) => state.devices[peer.fingerprint]?.state === "live")
    .map((peer) => peer.fingerprint).join(","));
  const results = useDeviceActivity(liveDevices, refresh);
  const statuses = useTaskStore((state) => state.statuses);
  const approvals = useTaskStore((state) => state.approvalQueryToken);
  const parents = useTaskStore((state) => state.parentRuns);
  const workflows = useTaskStore((state) => state.workflowOwners);
  const queue = useTaskStore((state) => state.queueRevision);
  const [clock, setClock] = useState(0);
  // Asynchronous question answers live outside the task store.
  useEffect(() => {
    const tick = () => { if (!document.hidden) setClock((value) => value + 1); };
    const timer = window.setInterval(tick, 6_000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  const local = useMemo(() => {
    const hidden = new Set(archived.map((thread) => thread.id));
    const workspaces = new Map((chat ? [...projects, chat] : projects).map((item) => [normalizedProjectPath(item.path), item]));
    const roots = ownershipRootIds(links);
    const rows: InboxRow[] = [];
    for (const { threadId, kind } of activitySignals()) {
      const thread = known[threadId];
      if (!thread || hidden.has(threadId)) continue;
      const workspace = workspaces.get(normalizedProjectPath(bindings[threadId] || thread.cwd));
      if (!workspace) continue;
      rows.push({ device: LOCAL_MACHINE, machine: localName, kind, workspace,
        thread: { id: threadId, title: thread.name || thread.preview || "Untitled thread", updatedAt: thread.updatedAt, child: isSubAgentThread(thread, links, roots) } });
    }
    return rows;
  }, [localName, projects, chat, known, bindings, archived, links, statuses, approvals, parents, workflows, queue, refresh, clock]);

  const rows = [...local];
  const notices: string[] = [];
  const live = new Set(liveDevices.split(","));
  for (const { fingerprint, name } of peers) {
    const result = live.has(fingerprint) ? results[fingerprint] : "unavailable";
    if (!result) notices.push(`Reading activity on ${name}…`);
    else if (result === "unsupported") notices.push(`Update Mythra Code on ${name} to see its activity.`);
    else if (result === "unavailable") notices.push(`Activity on ${name} is unavailable.`);
    else {
      for (const row of result.entries) rows.push({ ...row, device: fingerprint, machine: name });
      if (result.limited) notices.push(`Showing priority activity on ${name}. Open that computer for more.`);
    }
  }
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = rows.filter(({ thread, machine, workspace, kind }) => {
    if (!terms.length) return true;
    const text = [thread.title, machine, workspace.name, display[kind].label, thread.child ? "sub-agent" : ""].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const visible = matches.filter(({ kind }) => filter === "all" || display[kind].group === filter).sort(activityOrder);

  const open = async (row: InboxRow) => {
    if (opening) return;
    const { device, workspace, thread } = row;
    if (device === LOCAL_MACHINE) {
      if (switchMachine(LOCAL_MACHINE)) onLocal(workspace.id, thread.id);
      return;
    }
    // Reauthorize after a grant change or archive, and abandon a late reply
    // if the dialog closed, a different machine took focus or access went away.
    const generation = machineSwitchGeneration();
    setOpening(device);
    setError("");
    try {
      const result = await readRemoteActivity(device);
      if (!dialog.current || !isTopModalLayer(dialog.current) || generation !== machineSwitchGeneration()) return;
      const peer = useRemoteDevices.getState().snapshot?.devices.find((candidate) => candidate.fingerprint === device);
      const current = result.entries.find((item) => item.workspace.id === workspace.id && item.thread.id === thread.id);
      if (!peer?.canView || !peer.viewing || peer.state !== "connected" || !current
        || useRemoteStore.getState().devices[device]?.state !== "live") throw new Error();
      if (!switchMachine(device, peer.name)) return;
      if (!selectRemoteActivity(device, current)) throw new Error();
      setNewThreadTarget(device, undefined);
      onClose();
    } catch {
      if (dialog.current) {
        setError("This thread is no longer available here. Check the connection and shared projects.");
        setRefresh((version) => version + 1);
      }
    } finally { if (dialog.current) setOpening(null); }
  };

  return <div className="modal-backdrop activity-inbox-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="activity-inbox" ref={dialog} role="dialog" aria-modal="true" aria-label="Activity inbox">
      <header><Inbox size={16} aria-hidden="true" /><h2>Activity inbox</h2>
        <button type="button" className="icon-button" aria-label="Refresh activity" title="Refresh activity" onClick={() => { setError(""); setRefresh((value) => value + 1); }}><RefreshCw size={16} /></button>
        <button type="button" className="icon-button" aria-label="Close activity inbox" onClick={onClose}><X size={16} /></button>
      </header>
      <label className="activity-inbox-search"><Search size={16} aria-hidden="true" />
        <input data-autofocus="" type="search" value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder="Search threads, projects and computers" aria-label="Search threads, projects and computers"
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && visible.length === 1) void open(visible[0]); }} />
      </label>
      <div className="activity-inbox-filters" role="group" aria-label="Filter by status">
        {(Object.keys(filters) as Filter[]).map((id) => <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
          {filters[id]} <span>{id === "all" ? matches.length : matches.filter(({ kind }) => display[kind].group === id).length}</span>
        </button>)}
      </div>
      <div className="activity-inbox-list" aria-busy={Boolean(opening)}>
        {error && <p role="alert">{error}</p>}
        {notices.length > 0 && <p role="status">{notices.join(" ")}</p>}
        {opening && <p role="status">Opening conversation…</p>}
        {visible.map((row) => {
          const { thread, workspace, machine, device, kind } = row;
          const { icon: Icon, label, group } = display[kind];
          return <button type="button" key={JSON.stringify([device, thread.id])} className="activity-inbox-row" data-kind={kind} data-group={group}
            aria-disabled={Boolean(opening)} onClick={() => void open(row)}>
            {Icon ? <Icon size={16} aria-hidden="true" /> : <PixelStatus state={kind === "starting" ? "starting" : "working"} size="md" />}
            <span className="activity-inbox-context"><strong dir="auto">{thread.title}</strong>
              <small><bdi>{workspace.name}</bdi> · <bdi>{machine}</bdi>{thread.child && " · Sub-agent"}</small>
            </span>
            <span>{label}</span><ChevronRight size={14} aria-hidden="true" />
          </button>;
        })}
        {!visible.length && <p className="activity-inbox-empty">{terms.length ? "No matching activity." : filter === "all" ? "No current activity. Start a thread to see its progress here." : "No threads in this view."}</p>}
      </div>
    </div>
  </div>;
}
