import { useEffect, useRef, useState } from "react";
import { updateProgress, type AppUpdatePhase, type AppUpdateState } from "../lib/appUpdater";
import { toast, useToasts, type ToastInput } from "./ui/Toast";
import { isUpdateNoticePreviewScenario, playUpdateNoticePreview, type UpdateNoticePreviewScenario } from "./updateNoticePreview";

/** The slice of the updater the notice reads; the real updater satisfies it. */
export type UpdateNoticeState = Pick<AppUpdateState, "phase" | "availableVersion" | "downloadedBytes" | "totalBytes" | "error">;
/** What the notice is given: the state, plus the updater's install action when there is one. */
export type UpdateNoticeSource = UpdateNoticeState & { applyUpdate?: () => Promise<void> };

declare global {
  interface Window {
    /** Development builds only: play a preview scenario for a version, or hide it (null). */
    __mythraPreviewUpdateNotice?: (version: string | null, scenario?: UpdateNoticePreviewScenario) => void;
  }
}

// Long enough after launch that the entrance is watched rather than missed.
export const UPDATE_NOTICE_PREVIEW_DELAY_MS = 1_500;

/**
 * Development-only stand-in states for previewing the notice in the native dev
 * build. It never touches the updater: Settings keeps showing the real update
 * state, and production bundles compile the whole hook away. "Restart to
 * update" in a preview plays the install scenario instead of installing.
 *
 *   VITE_PREVIEW_UPDATE_NOTICE=9.9.9 npm run desktop
 *   VITE_PREVIEW_UPDATE_NOTICE=9.9.9 VITE_PREVIEW_UPDATE_SCENARIO=install npm run desktop
 *   window.__mythraPreviewUpdateNotice("9.9.9", "install")  // or null to hide
 *
 * Scenarios: available (default), install, install-unknown-size, failure.
 *
 * Chosen once at module load: in a production build the condition is the
 * constant `false`, so the hook and the scripted driver are dropped entirely.
 */
export const useUpdateNoticePreview: () => UpdateNoticeSource | null = import.meta.env.DEV
  ? useDevelopmentUpdateNoticePreview
  : () => null;

function useDevelopmentUpdateNoticePreview(): UpdateNoticeSource | null {
  const [state, setState] = useState<UpdateNoticeState | null>(null);
  const playRef = useRef<((version: string, scenario: UpdateNoticePreviewScenario) => void) | null>(null);
  useEffect(() => {
    let stop: (() => void) | null = null;
    const play = (version: string | null | undefined, scenario: string | undefined) => {
      stop?.();
      stop = null;
      const trimmed = version?.trim();
      if (!trimmed) {
        setState(null);
        return;
      }
      const requested = scenario?.trim() || "available";
      if (!isUpdateNoticePreviewScenario(requested)) console.warn(`Unknown update notice preview scenario "${requested}"; showing "available".`);
      stop = playUpdateNoticePreview(trimmed, isUpdateNoticePreviewScenario(requested) ? requested : "available", setState);
    };
    playRef.current = play;
    const initial = import.meta.env.VITE_PREVIEW_UPDATE_NOTICE?.trim();
    const timer = initial
      ? window.setTimeout(() => play(initial, import.meta.env.VITE_PREVIEW_UPDATE_SCENARIO), UPDATE_NOTICE_PREVIEW_DELAY_MS)
      : undefined;
    window.__mythraPreviewUpdateNotice = play;
    return () => {
      window.clearTimeout(timer);
      stop?.();
      playRef.current = null;
      delete window.__mythraPreviewUpdateNotice;
    };
  }, []);
  if (!state) return null;
  const version = state.availableVersion;
  return { ...state, applyUpdate: async () => { if (version) playRef.current?.(version, "install"); } };
}

const ACTIVE_PHASES: ReadonlySet<AppUpdatePhase> = new Set(["downloading", "installing", "restarting"]);
type Stage = "available" | "downloading" | "installing" | "restarting" | "failed";

// Decimal megabytes, like the Finder and Explorer report file sizes.
function megabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1);
}

/**
 * The update notice is a toast on the shared queue (05 P17): top right,
 * persistent, with "Restart to update" and "View" while an update waits, then
 * the same toast carries download, install and restart as a progress toast,
 * so the progress appears where the person was already looking.
 *
 * Renders nothing itself; it drives the toast from the updater's state.
 * Closing an "available" toast hides that version for this session (a newer
 * release returns). An install in progress always comes back at its next
 * stage: the app is about to restart, and that should not come as a surprise.
 * A failure is only shown when this notice watched the install fail; errors
 * from a manual check in Settings stay in Settings.
 *
 * The download's byte count is announced in 5% steps, not on every chunk.
 */
export function UpdateNotice({ update, onOpen }: { update: UpdateNoticeSource; onOpen: () => void }) {
  const { phase, availableVersion: version } = update;
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [closedStage, setClosedStage] = useState<Stage | null>(null);
  const [previousPhase, setPreviousPhase] = useState(phase);
  const [failureShown, setFailureShown] = useState(false);
  if (phase !== previousPhase) {
    setPreviousPhase(phase);
    setFailureShown(phase === "error" && ACTIVE_PHASES.has(previousPhase));
    setClosedStage(null);
  }

  const stage: Stage | null = phase === "available" ? (version && version !== dismissedVersion ? "available" : null)
    : ACTIVE_PHASES.has(phase) ? phase as Stage
      : phase === "error" && failureShown ? "failed"
        : null;
  const name = version ? `Mythra Code ${version}` : "the update";
  const progress = updateProgress(update.downloadedBytes, update.totalBytes);

  // Latest callbacks for the toast's actions, which outlive this render.
  const actionsRef = useRef({ onOpen, applyUpdate: update.applyUpdate });
  actionsRef.current = { onOpen, applyUpdate: update.applyUpdate };
  const canRestart = Boolean(update.applyUpdate);

  let input: ToastInput | null = null;
  if (stage === "available") {
    input = {
      kind: "info",
      title: `${name} is available`,
      detail: canRestart ? "Restart now to install it, or later from Settings." : "Update and restart from Settings.",
      actions: [
        ...(canRestart ? [{ label: "Restart to update", run: () => { void actionsRef.current.applyUpdate?.(); } }] : []),
        { label: "View", run: () => actionsRef.current.onOpen() },
      ],
    };
  } else if (stage === "downloading") {
    const step = progress === null ? null : Math.floor(progress / 5) * 5;
    const total = update.totalBytes;
    input = {
      kind: "progress",
      title: `Downloading ${name}`,
      detail: step !== null && total ? `${step}% of ${megabytes(total)} MB · restarts once installed`
        : update.downloadedBytes > 0 ? `${megabytes(Math.floor(update.downloadedBytes / 1_000_000) * 1_000_000)} MB · restarts once installed` : "Starting…",
      actions: [{ label: "View", run: () => actionsRef.current.onOpen() }],
    };
  } else if (stage === "installing") {
    input = { kind: "progress", title: `Installing ${name}`, detail: "Verifying the signed update", actions: [{ label: "View", run: () => actionsRef.current.onOpen() }] };
  } else if (stage === "restarting") {
    input = { kind: "progress", title: "Restarting Mythra Code", detail: version ? `Version ${version} is installed` : "The update is installed", actions: [] };
  } else if (stage === "failed") {
    input = {
      kind: "error",
      title: "The update didn’t finish",
      detail: update.error || "The update could not be completed.",
      actions: [{ label: "View details", run: () => actionsRef.current.onOpen() }],
    };
  }
  if (input) input.durationMs = 0;
  const shown = stage && stage !== closedStage ? input : null;
  // Only re-render the toast when what it says changes.
  const key = shown ? JSON.stringify([shown.kind, shown.title, shown.detail, shown.actions?.map((action) => action.label)]) : "";

  const list = useToasts();
  const toastId = useRef<string | null>(null);
  const shownKey = useRef("");
  const inputRef = useRef(shown);
  inputRef.current = shown;
  const present = toastId.current ? list.some((entry) => entry.id === toastId.current) : false;

  useEffect(() => {
    const id = toastId.current;
    if (id && !present) {
      // Closed by the person (× or one of its actions).
      toastId.current = null;
      shownKey.current = "";
      if (stage === "available") setDismissedVersion(version);
      else if (stage === "failed") setFailureShown(false);
      else if (stage) setClosedStage(stage);
      return;
    }
    const next = inputRef.current;
    if (!next) {
      if (id) { toastId.current = null; shownKey.current = ""; toast.dismiss(id); }
      return;
    }
    if (shownKey.current === key) return;
    shownKey.current = key;
    if (id) toast.update(id, next);
    else toastId.current = toast.show(next);
  }, [key, present, stage, version]);

  useEffect(() => () => {
    const id = toastId.current;
    toastId.current = null;
    shownKey.current = "";
    if (id) toast.dismiss(id);
  }, []);
  return null;
}
