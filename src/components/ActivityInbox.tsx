import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { IconButton, PixelStatus, type PixelState } from "./ui";
import type { ArchivedThread, Project, Thread } from "../types";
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

// Filter chips in the order 05 P20 lists them; "Needs you" leads when
// anything needs you.
const filters = { attention: "Needs you", live: "In progress", ended: "Finished", all: "All" } as const;
type Filter = keyof typeof filters;
/** Every kind's chip, words and dot-matrix glyph (no spinner, no icon soup). */
const display: Record<ActivityKind, { group: Exclude<Filter, "all">; label: string; glyph: PixelState }> = {
  approval: { group: "attention", label: "Needs approval", glyph: "needs-you" },
  question: { group: "attention", label: "Needs an answer", glyph: "needs-you" },
  unknown: { group: "attention", label: "Status unknown", glyph: "unknown" },
  paused: { group: "attention", label: "Paused", glyph: "paused" },
  failed: { group: "attention", label: "Failed", glyph: "failed" },
  delivery: { group: "attention", label: "Send failed", glyph: "failed" },
  starting: { group: "live", label: "Starting", glyph: "starting" },
  working: { group: "live", label: "Working", glyph: "working" },
  waiting: { group: "live", label: "Waiting for sub-agents", glyph: "queued" },
  review: { group: "ended", label: "New result", glyph: "done-unread" },
  completed: { group: "ended", label: "Completed", glyph: "done" },
  stopped: { group: "ended", label: "Stopped", glyph: "stopped" },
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

/**
 * Activity (05 P20; formerly called the Inbox): threads that need you, at work or finished, across
 * projects and connected computers. The body of an anchored popover beside
 * the sidebar's Activity row; its rows are inbox-style two-line cards.
 */
export default function ActivityInbox({ localName, projects, chat, known, bindings, archived, links, onLocal, onClose }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState<string | null>(null);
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
  // The search field takes focus however Activity was opened.
  useEffect(() => { const frame = requestAnimationFrame(() => searchRef.current?.focus()); return () => cancelAnimationFrame(frame); }, []);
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
      rows.push({ device: LOCAL_MACHINE, machine: localName, kind, workspace: workspace.isChat ? { id: workspace.id, name: "Chats" } : workspace,
        thread: { id: threadId, title: thread.name || thread.preview || "Untitled thread", updatedAt: thread.updatedAt, child: isSubAgentThread(thread, links, roots) } });
    }
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  const count = (id: Filter) => id === "all" ? matches.length : matches.filter(({ kind }) => display[kind].group === id).length;
  // Needs you leads when anything needs you; otherwise everything shows.
  const shownFilter: Filter = filter ?? (count("attention") > 0 ? "attention" : "all");
  const visible = matches.filter(({ kind }) => shownFilter === "all" || display[kind].group === shownFilter).sort(activityOrder);
  const showMachine = peers.length > 0;

  const open = async (row: InboxRow) => {
    if (opening) return;
    const { device, workspace, thread } = row;
    if (device === LOCAL_MACHINE) {
      if (switchMachine(LOCAL_MACHINE)) { onClose(); onLocal(workspace.id, thread.id); }
      return;
    }
    // Reauthorize after a grant change or archive, and abandon a late reply
    // if Activity closed, a different machine took focus or access went away.
    const generation = machineSwitchGeneration();
    setOpening(device);
    setError("");
    try {
      const result = await readRemoteActivity(device);
      if (!root.current || generation !== machineSwitchGeneration()) return;
      const peer = useRemoteDevices.getState().snapshot?.devices.find((candidate) => candidate.fingerprint === device);
      const current = result.entries.find((item) => item.workspace.id === workspace.id && item.thread.id === thread.id);
      if (!peer?.canView || !peer.viewing || peer.state !== "connected" || !current
        || useRemoteStore.getState().devices[device]?.state !== "live") throw new Error();
      if (!switchMachine(device, peer.name)) return;
      if (!selectRemoteActivity(device, current)) throw new Error();
      setNewThreadTarget(device, undefined);
      onClose();
    } catch {
      if (root.current) {
        setError("This thread is no longer available here. Check the connection and shared projects.");
        setRefresh((version) => version + 1);
      }
    } finally { if (root.current) setOpening(null); }
  };

  const moveFocus = (from: HTMLElement, delta: number) => {
    const rowsInList = Array.from(root.current?.querySelectorAll<HTMLElement>(".inbox-card") ?? []);
    const index = rowsInList.indexOf(from);
    const next = index < 0 ? rowsInList[delta > 0 ? 0 : rowsInList.length - 1] : rowsInList[index + delta];
    if (next) next.focus();
    else if (delta < 0) searchRef.current?.focus();
  };

  return <div className="inbox" ref={root} aria-busy={Boolean(opening)}>
    <div className="inbox-search">
      <Search size={16} aria-hidden="true" />
      <input ref={searchRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder={showMachine ? "Search threads, projects and computers" : "Search threads and projects"}
        aria-label={showMachine ? "Search threads, projects and computers" : "Search threads and projects"}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); moveFocus(event.currentTarget, 1); }
          else if (event.key === "Enter" && !event.nativeEvent.isComposing && visible.length) { event.preventDefault(); void open(visible[0]); }
        }} />
      <IconButton label="Refresh" icon={RefreshCw} size="sm" onClick={() => { setError(""); setRefresh((value) => value + 1); }} />
    </div>
    <div className="inbox-filters" role="group" aria-label="Show">
      {(Object.keys(filters) as Filter[]).map((id) => <button type="button" key={id} className="inbox-chip" aria-pressed={shownFilter === id} onClick={() => setFilter(id)}>
        {filters[id]} <span className="ui-num">{count(id)}</span>
      </button>)}
    </div>
    <div className="inbox-list" role="list" aria-label={filters[shownFilter]}>
      {error && <p className="inbox-note is-error" role="alert">{error}</p>}
      {notices.length > 0 && <p className="inbox-note" role="status">{notices.join(" ")}</p>}
      {opening && <p className="inbox-note" role="status">Opening conversation…</p>}
      {visible.map((row) => {
        const { thread, workspace, machine, device, kind } = row;
        const { label, glyph, group } = display[kind];
        const context = [workspace.name, showMachine ? machine : "", thread.child ? "Sub-agent" : ""].filter(Boolean).join(" · ");
        return <div role="listitem" key={JSON.stringify([device, thread.id])}>
          <button type="button" className={`thread-card inbox-card ${group === "attention" ? "attention" : group === "live" ? "live" : "settled"}`} data-kind={kind}
            aria-disabled={Boolean(opening)} aria-label={`Open ${thread.title}, ${label}, ${context}`}
            onClick={() => void open(row)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); moveFocus(event.currentTarget, event.key === "ArrowDown" ? 1 : -1); }
            }}>
            <span className="thread-card-status-slot" aria-hidden="true"><PixelStatus state={glyph} size="md" live={kind === "working"} /></span>
            <span className="thread-card-title" dir="auto">{thread.title}</span>
            <span className="thread-card-context">
              <span className="thread-card-part"><span className={`thread-card-state${group === "attention" ? " attention" : group === "live" ? " working" : ""}`}>{label}</span></span>
              <span className="thread-card-part"><bdi>{context}</bdi></span>
            </span>
          </button>
        </div>;
      })}
      {!visible.length && <div className="inbox-empty" role="status">
        <strong>{terms.length ? "No matching threads" : shownFilter === "attention" ? "Nothing needs you" : shownFilter === "live" ? "Nothing is running" : shownFilter === "ended" ? "Nothing finished yet" : "Nothing needs you"}</strong>
        <span>{terms.length ? "Try fewer or different words." : "Agents that ask for approval show up here."}</span>
      </div>}
    </div>
  </div>;
}
