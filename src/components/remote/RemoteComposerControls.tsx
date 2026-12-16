import { useEffect, useMemo, useRef, useState } from "react";
import type { ChildAgentTarget, ProjectSubagentSettings, Provider } from "../../types";
import type { ChildAgentReadiness } from "../../lib/childAgents";
import type { HostContextResult, WireExecutionSettings, WireSubagents } from "../../lib/remote/wire";
import { PermissionPicker } from "../PermissionPicker";
import { SubAgentCommandCenter } from "../SubAgentCommandCenter";
import { useRemoteWorkers } from "./useRemoteWorkers";
import type { ChildAgentModelCatalogs } from "../subAgentModelOptions";

const DEFAULT_SUBAGENTS: WireSubagents = { enabled: false, engine: "mythra", maxConcurrent: 4 };

/** The real permission and sub-agent pickers. Each choice is sent to the host,
 * which checks it against what this device has been given. */
export function RemoteComposerControls({ device, workspaceId, revision, onOpenThread, context, chosen, name, provider, running, threadId, scopeKey, onSettings, onNotice, onOpenSettings }: {
  device: string;
  workspaceId: string | undefined;
  revision: string;
  onOpenThread: (id: string) => void;
  context: HostContextResult | undefined;
  /** A new thread's choices, not yet saved in a thread. */
  chosen?: Pick<WireExecutionSettings, "permission" | "subagents">;
  name: string;
  provider: Provider;
  running: boolean;
  threadId: string | undefined;
  scopeKey: string;
  onSettings: (change: Pick<WireExecutionSettings, "permission" | "subagents">) => void;
  onNotice: (message: string) => void;
  onOpenSettings: () => void;
}) {
  const execution = context?.execution;
  const permission = chosen?.permission ?? execution?.permission ?? "ask";
  const subagents = chosen?.subagents ?? execution?.subagents ?? DEFAULT_SUBAGENTS;
  const fullAccess = Boolean(context?.capabilities.fullAccess);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("pointerdown", onPointerDown); document.removeEventListener("keydown", onKeyDown); };
  }, [open]);
  const description = useMemo(() => ({
    "read-only": "Inspect without changing files",
    ask: `Work on ${name}; ask for elevated actions`,
    full: `Unrestricted access on ${name}`,
  }), [name]);
  const readiness = useMemo<ChildAgentReadiness>(() => {
    const ready = (id: Provider) => Boolean(context?.providers.some((entry) => entry.id === id && entry.ready));
    return { codexRuntimeAvailable: ready("openai"), openAiSignedIn: ready("openai"), openRouterReady: ready("openrouter"), openAiCustomReady: ready("openai_custom"),
      lmStudioReady: ready("lmstudio"), claudeReady: ready("claude"), cursorReady: ready("cursor") };
  }, [context?.providers]);
  // Hosts that keep the Automatic limit apart report it; older hosts don't,
  // and the limit is then only described, as before.
  const automatic = execution?.subagents?.automaticLimit;
  const chosenAutomatic = subagents.setAutomaticMaxConcurrent;
  const automaticValue = automatic ? (typeof chosenAutomatic === "number" ? chosenAutomatic : automatic.value) : undefined;
  const automaticSource = automatic ? (typeof chosenAutomatic === "number" ? "thread" : chosenAutomatic === null && automatic.source === "thread" ? undefined : automatic.source) : undefined;
  const automaticEditable = Boolean(automatic && subagents.engine === "mythra" && automatic.locked !== "child" && automatic.locked !== "crews");
  const policy = useMemo<ProjectSubagentSettings>(() => {
    const targets = (subagents.crew ?? []) as ChildAgentTarget[];
    return { enabled: subagents.enabled, maxConcurrent: subagents.engine === "mythra" && automaticValue !== undefined ? automaticValue : subagents.maxConcurrent,
      childAgents: { enabled: targets.length > 0, targets } };
  }, [automaticValue, subagents]);
  const modelCatalogs = useMemo(() => Object.fromEntries((context?.providers ?? []).map((entry) => [entry.id,
    entry.models.map((model) => ({ id: model.id, name: model.name }))])) as ChildAgentModelCatalogs, [context?.providers]);
  const { workers, pending, act } = useRemoteWorkers(device, name, { workspaceId, threadId }, revision, running);
  const workerAction = async (op: "agents.stop" | "agents.accept", id: string) => {
    const message = await act(op, id);
    if (message) onNotice(message);
  };
  // A saved thread's Automatic limit changes only when this write sets it; a
  // draft keeps its choice until it is sent.
  const change = (next: Partial<WireSubagents>) => {
    const { setAutomaticMaxConcurrent: _kept, ...rest } = subagents;
    onSettings({ subagents: { ...(threadId ? rest : subagents), ...next } });
  };
  return <>
    <PermissionPicker value={permission} open={open} rootRef={root} description={description} onOpenChange={setOpen} onChange={(mode) => onSettings({ permission: mode })}
      disabledReason={(mode) => mode === "full" && !fullAccess ? `Full access is turned off for this device on ${name}. Turn it on in Devices on that device.` : undefined} />
    <SubAgentCommandCenter policy={policy} engine={subagents.engine} provider={provider} nativeMaxConcurrent={subagents.maxConcurrent} nativeOptions={subagents.nativeOptions}
      autoCompactTokens={subagents.autoCompactTokens} nativeDefaultModel={context?.selected.model}
      contextKey={threadId ?? `new:${scopeKey}`} capturedPolicy={null} mode={automatic?.locked === "child" ? "child" : "open"} readiness={readiness} workers={workers} pendingSummary={pending}
      parentActive={running || automatic?.locked === "busy"}
      onOpenWorker={async (worker) => onOpenThread(worker.id)} onStopWorker={(worker) => workerAction("agents.stop", worker.id)}
      onAcceptWorker={(worker) => workerAction("agents.accept", worker.id)}
      scopeLabel={threadId ? "this thread" : "this new thread"} projectOverride={false} modelCatalogs={modelCatalogs} onUnavailable={onNotice} onOpenSettings={onOpenSettings}
      onEngineChange={(engine) => change({ engine })}
      onNativeMaxConcurrentChange={(maxConcurrent) => change({ maxConcurrent })}
      {...(automaticEditable ? {
        onMaxConcurrentChange: (max: number) => change({ setAutomaticMaxConcurrent: max }),
        onMaxConcurrentReset: () => change({ setAutomaticMaxConcurrent: null }),
        automaticLimitSource: automaticSource,
        automaticLastRun: automatic?.lastRun,
      } : {})}
      onNativeOptionsChange={(nativeOptions) => change({ nativeOptions: nativeOptions as WireSubagents["nativeOptions"] })}
      onChange={(next) => {
        // Providers and models are chosen per spawn; only the switch changes here.
        change({ enabled: next.enabled });
      }} />
  </>;
}
