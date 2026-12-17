import { useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Download, ExternalLink, RotateCcw } from "lucide-react";
import { Button } from "../ui/Button";
import { SettingInfo } from "../SettingsBits";
import { SettingRow, SettingStatus, SettingsGroup, type StatusTone } from "./SettingRow";
import { RELEASE_NOTES_URL } from "../../lib/appConfig";
import { updateProgress, type AppUpdater } from "../../lib/appUpdater";
import { friendlyError } from "../../lib/errors";
import type { ClaudeRuntimeStatus } from "../../lib/claude";
import {
  cachedDeveloperRuntimeUpdates, checkDeveloperRuntimeUpdates, updateDeveloperRuntime,
  type DeveloperRuntimeTarget, type DeveloperRuntimeTargetStatus, type DeveloperRuntimeUpdater,
} from "../../lib/runtimeUpdates";

export function useDeveloperRuntimeUpdater(
  onClaudeRefresh: (() => Promise<ClaudeRuntimeStatus | null>) | undefined,
  enabled: boolean,
): DeveloperRuntimeUpdater {
  const [status, setStatus] = useState(() => cachedDeveloperRuntimeUpdates());
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState<DeveloperRuntimeTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const requestRef = useRef(0);
  const operationRef = useRef<"check" | "update" | null>(null);

  const checkForUpdates = async () => {
    if (!enabled || !isTauri() || operationRef.current) return;
    operationRef.current = "check";
    const request = ++requestRef.current;
    setChecking(true);
    setError(null);
    setMessage(null);
    try {
      const next = await checkDeveloperRuntimeUpdates();
      if (requestRef.current === request) setStatus(next);
    } catch (reason) {
      if (requestRef.current === request) setError(friendlyError(reason));
    } finally {
      operationRef.current = null;
      if (requestRef.current === request) setChecking(false);
    }
  };

  const updateRuntime = async (target: DeveloperRuntimeTarget) => {
    if (!enabled || !isTauri() || operationRef.current) return;
    operationRef.current = "update";
    const request = ++requestRef.current;
    setUpdating(target);
    setError(null);
    setMessage(null);
    try {
      const result = await updateDeveloperRuntime(target);
      if (requestRef.current !== request) return;
      setStatus(result.status);
      setMessage(result.restartRequired
        ? `${result.message}\n\nRestart Mythra Code when convenient to use the updated Codex CLI.`
        : result.message);
      if (target === "claude" && onClaudeRefresh) {
        try {
          await onClaudeRefresh();
        } catch (reason) {
          if (requestRef.current === request) {
            setMessage(`${result.message}\n\nClaude Code updated, but Mythra Code could not refresh its account and model catalog yet: ${friendlyError(reason)}. Reopen the app or refresh the Claude catalog to try again.`);
          }
        }
      }
    } catch (reason) {
      if (requestRef.current === request) {
        setError(friendlyError(reason));
        setStatus(cachedDeveloperRuntimeUpdates());
      }
    } finally {
      operationRef.current = null;
      setUpdating((current) => current === target ? null : current);
    }
  };

  return { status, checking, updating, error, message, checkForUpdates, updateRuntime };
}

/** Busy while either updater is checking, downloading or installing. */
export function updatesBusy(appUpdater: AppUpdater, runtimes: DeveloperRuntimeUpdater): boolean {
  return ["checking", "downloading", "installing", "restarting"].includes(appUpdater.phase) || runtimes.checking || runtimes.updating !== null;
}

/** The page header's one action: check Mythra Code and both runtimes. */
export function CheckForUpdatesButton({ appUpdater, runtimes }: { appUpdater: AppUpdater; runtimes: DeveloperRuntimeUpdater }) {
  const checking = appUpdater.phase === "checking" || runtimes.checking;
  return <Button icon={RotateCcw} busy={checking} disabled={updatesBusy(appUpdater, runtimes)}
    onClick={() => void Promise.all([appUpdater.checkForUpdates(), runtimes.checkForUpdates()])}>Check for updates</Button>;
}

function appStatus(appUpdater: AppUpdater, progress: number | null): { tone: StatusTone; text: string; detail: string } {
  switch (appUpdater.phase) {
    case "checking": return { tone: "busy", text: "Checking…", detail: "Checking GitHub Releases for a newer signed version." };
    case "current": return { tone: "ok", text: "Up to date", detail: "You have the newest available version." };
    case "available": return { tone: "attention", text: "Update available", detail: `Version ${appUpdater.availableVersion} is ready to download.` };
    case "downloading": return { tone: "busy", text: progress === null ? "Downloading…" : `Downloading ${progress}%`, detail: "Downloading the signed update." };
    case "installing": return { tone: "busy", text: "Installing…", detail: "Verifying and installing the update." };
    case "restarting": return { tone: "busy", text: "Restarting…", detail: "Update installed. Restarting Mythra Code." };
    case "error": return { tone: "error", text: "Couldn’t update", detail: appUpdater.error || "The update could not be completed." };
    default: return { tone: "unknown", text: "Not checked yet", detail: "Updates are checked against the public Mythra Code releases." };
  }
}

function RuntimeRow({ target, name, status, updater, warning }: {
  /** The running runtime's own warning (it was in Advanced › Diagnostics). */
  warning?: string | null;
  target: DeveloperRuntimeTarget;
  name: string;
  status: DeveloperRuntimeTargetStatus | null;
  updater: DeveloperRuntimeUpdater;
}) {
  const updating = updater.updating === target;
  const busy = updater.checking || updater.updating !== null;
  const stale = Boolean(status?.latestVersionStale || status?.installedVersionStale);
  const needsRestart = target === "codex" && Boolean(status?.restartRequired) && !status?.installedVersionStale;
  const installedCurrent = Boolean(status?.installed && status.currentVersion && status.latestVersion && !status.updateAvailable && !status.error && !stale);
  const provablyCurrent = installedCurrent && !status?.notice && !needsRestart;
  // A pending restart is not another available download.
  const actionAvailable = Boolean(status?.canUpdate && !installedCurrent);
  const tone: StatusTone = updating || updater.checking ? "busy"
    : status?.error ? "error"
      : stale ? "unknown"
        : status?.updateAvailable || status?.installed === false || needsRestart ? "attention"
          : provablyCurrent ? "ok" : "unknown";
  const statusText = updating ? "Updating…"
    : updater.checking ? "Checking…"
      : status?.error ? "Couldn’t check"
        : stale ? "Can’t verify"
          : status?.installed === false ? "Not installed"
            : status?.updateAvailable ? `${status.latestVersion} available`
              : needsRestart ? "Restart to use"
                : provablyCurrent ? "Up to date" : "Not checked yet";
  const detail = status?.error ? status.error
    : stale ? `Couldn’t refresh ${name} updates. Showing what was checked before.`
      : status?.installed === false ? `Install ${status.latestVersion ? `version ${status.latestVersion}` : "the latest version"} from its official publisher.`
        : needsRestart ? "Restart Mythra Code when your work is done to use the installed version. Nothing restarts on its own."
          : target === "claude" && status?.installed && !status.installedVersionStale ? "New runs use the installed version. Restart Claude Code separately in any open terminal."
            : status?.installed ? `Installed · ${status.source ?? "Local runtime"}` : "Used by Mythra Code to run agents.";
  const title = status?.currentVersion ? `${name} ${status.currentVersion}` : name;
  return (
    <SettingRow
      id={`updates.runtime.${target}`}
      label={title}
      description={<>
        {detail}
        {target === "codex" && status?.runningVersion && status.runningVersion !== status.currentVersion && <> · Running {status.runningVersion}</>}
        {status?.notice && <> · {status.installedVersionStale ? `Previously reported: ${status.notice}` : status.notice}</>}
        {warning && <> · {warning}</>}
      </>}
      status={<SettingStatus tone={tone}>{statusText}</SettingStatus>}
      control={status && (status.error || stale) ? <Button size="sm" icon={RotateCcw} disabled={busy} onClick={() => void updater.checkForUpdates()}>Try again</Button>
        : actionAvailable ? <Button size="sm" variant="primary" icon={Download} busy={updating} disabled={busy} onClick={() => void updater.updateRuntime(target)}>
          {status?.installed === false ? "Install" : "Update"}
        </Button> : undefined}
    >
      {(status?.path || status?.runningPath || (status && !status.canUpdate)) && <details className="set-row-more">
        <summary>{status?.installedVersionStale ? "Previously detected location" : "Location"}</summary>
        <dl>
          {status?.path && <><dt>Installed</dt><dd title={status.path}>{status.path}</dd></>}
          {status?.runningPath && <><dt>Running in Mythra Code</dt><dd title={status.runningPath}>{status.runningPath}</dd></>}
        </dl>
        {status && !status.canUpdate && <p>Mythra Code won’t overwrite a custom executable path.</p>}
      </details>}
    </SettingRow>
  );
}

/**
 * Updates (05 P6): one hero row for Mythra Code with its version, status and
 * the one action that applies, then a row per agent runtime.
 */
export function UpdatesPage({ appUpdater, runtimes, codexWarning }: { appUpdater: AppUpdater; runtimes: DeveloperRuntimeUpdater; codexWarning?: string | null }) {
  const progress = updateProgress(appUpdater.downloadedBytes, appUpdater.totalBytes);
  const status = appStatus(appUpdater, progress);
  const action = appUpdater.phase === "available"
    ? <Button variant="primary" icon={Download} onClick={() => void appUpdater.applyUpdate()}>Download and restart</Button>
    : appUpdater.phase === "error" ? appUpdater.restartPending
      ? <Button variant="primary" icon={RotateCcw} onClick={() => void appUpdater.applyUpdate()}>Restart to update</Button>
      : <Button icon={RotateCcw} onClick={() => void appUpdater.checkForUpdates()}>Try again</Button>
      : undefined;
  return <>
    <SettingsGroup title="Mythra Code">
      <SettingRow
        id="updates.mythra-code"
        className="set-row-hero"
        label={<>Mythra Code {appUpdater.currentVersion}{appUpdater.availableVersion && <span className="set-row-hero-next"> → {appUpdater.availableVersion}</span>}</>}
        description={status.detail}
        status={<SettingStatus tone={status.tone}>{status.text}</SettingStatus>}
        control={action}
      >
        {(appUpdater.phase === "downloading" || appUpdater.phase === "installing") && (
          <div className={`set-progress${progress === null ? " is-indeterminate" : ""}`} role="progressbar" aria-label="Update download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined}>
            <span style={progress === null ? undefined : { width: `${progress}%` }} />
          </div>
        )}
        {appUpdater.notes && <div className="set-release-notes">
          <strong>What’s new{appUpdater.publishedAt && <small> · {new Date(appUpdater.publishedAt).toLocaleDateString()}</small>}</strong>
          <p>{appUpdater.notes}</p>
        </div>}
      </SettingRow>
      <SettingRow id="updates.release-notes" label="Release notes" description="Every version’s changes, on GitHub."
        control={<Button size="sm" variant="ghost" iconAfter={ExternalLink} onClick={() => void openUrl(RELEASE_NOTES_URL)}>Open</Button>} />
    </SettingsGroup>
    <SettingsGroup title="Agent runtimes" note="Claude Code and the Codex CLI run your agents. Mythra Code can update them for you.">
      <RuntimeRow target="claude" name="Claude Code" status={runtimes.status?.claude ?? null} updater={runtimes} />
      <RuntimeRow target="codex" name="Codex CLI" status={runtimes.status?.codex ?? null} updater={runtimes} warning={codexWarning} />
      {runtimes.error && <div className="set-row-message is-error" role="alert">{runtimes.error}</div>}
      {runtimes.message && <div className="set-row-message" role="status">{runtimes.message.slice(-2_000)}</div>}
    </SettingsGroup>
    <p className="set-footnote">Updates come only from official channels. <SettingInfo label="How updates are verified">Mythra Code packages must match this app’s updater key. Claude Code and Codex CLI installers are fetched over HTTPS from their official publishers and verify the release assets they install.</SettingInfo></p>
  </>;
}
