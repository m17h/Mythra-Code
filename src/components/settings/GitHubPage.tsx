import { useEffect, useId, useRef, useState } from "react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Copy, Download, ExternalLink, FolderOpen, GitFork, RotateCcw } from "lucide-react";
import { Button, IconButton } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { SettingInfo } from "../SettingsBits";
import { SettingRow, SettingStatus, SettingsGroup } from "./SettingRow";
import { parseGitHubCloneTarget, type GitHubAccountStatus } from "../../lib/github";
import { formatGitError, friendlyError } from "../../lib/errors";
import { joinPath } from "../../lib/paths";

/**
 * Clone a repository into a new project. A dialog, not an always-open form:
 * the GitHub page offers it as one row, and the sidebar's add-project menu can
 * open the same dialog. `onClone` resolves true once the clone has started.
 */
export function CloneRepositoryDialog({ open, onClose, signedIn, busy, onClone, onOpenGitHubSettings }: {
  open: boolean;
  onClose: () => void;
  signedIn: boolean;
  busy: boolean;
  onClone: (url: string, parentFolder: string) => Promise<boolean>;
  /** Shown when GitHub isn't signed in yet. */
  onOpenGitHubSettings?: () => void;
}) {
  const id = useId();
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState("");
  const [choosing, setChoosing] = useState(false);
  const choosingRef = useRef(false);
  const [error, setError] = useState("");
  const target = parseGitHubCloneTarget(url);
  useEffect(() => { if (!open) setError(""); }, [open]);

  const chooseParent = async () => {
    if (choosingRef.current || busy) return;
    choosingRef.current = true;
    setChoosing(true);
    setError("");
    try {
      const selected = await openFolderDialog({ directory: true, multiple: false, title: "Choose the folder to clone into", ...(parent ? { defaultPath: parent } : {}) });
      if (typeof selected === "string" && selected) setParent(selected);
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      choosingRef.current = false;
      setChoosing(false);
    }
  };
  const clone = async () => {
    setError("");
    try {
      if (await onClone(url, parent)) { setUrl(""); onClose(); }
    } catch (reason) { setError(formatGitError(reason)); }
  };
  const ready = signedIn && !busy && !choosing && Boolean(target) && Boolean(parent);
  return (
    <Dialog open={open} onClose={onClose} size="md" title="Clone a repository" description="Download a GitHub repository and add it as a project." closeButton
      footerStart={!signedIn && onOpenGitHubSettings ? <Button variant="link" onClick={onOpenGitHubSettings}>Sign in to GitHub…</Button> : undefined}
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={Download} busy={busy} disabled={!ready} onClick={() => void clone()}>Clone</Button>
      </>}>
      <div className="set-dialog-form">
        <label className="field-label" htmlFor={`${id}-url`}>
          <span>Repository URL</span>
          <input id={`${id}-url`} value={url} disabled={busy || choosing} placeholder="https://github.com/owner/repository"
            aria-describedby={`${id}-url-help`} aria-invalid={Boolean(url.trim() && !target)}
            onChange={(event) => { setError(""); setUrl(event.target.value); }}
            onKeyDown={(event) => { if (event.key === "Enter" && ready) { event.preventDefault(); void clone(); } }} />
          <small id={`${id}-url-help`}>{url.trim() && !target ? "Enter a GitHub repository URL whose folder name works on macOS and Windows." : "A new folder named after the repository is created. Existing folders are never overwritten."}</small>
        </label>
        <div className="field-label">
          <span>Clone into</span>
          <div className="set-path-picker">
            <span className="set-path" title={parent || undefined}>{target && parent ? joinPath(parent, target.name) : parent || "No folder chosen"}</span>
            <Button size="sm" icon={FolderOpen} busy={choosing} disabled={busy} onClick={() => void chooseParent()}>{parent ? "Change…" : "Choose…"}</Button>
          </div>
        </div>
        {!signedIn && <p className="set-dialog-note">Sign in to GitHub first. Cloning uses the official GitHub CLI.</p>}
        {error && <p className="set-dialog-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

/** Settings → Connections → GitHub. */
export function GitHubPage({ status, busy, loginPending, signInError, onSignIn, onRefresh, onClone }: {
  status: GitHubAccountStatus | null;
  busy: boolean;
  loginPending: boolean;
  signInError: string;
  onSignIn: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onClone: (url: string, parentFolder: string) => Promise<boolean>;
}) {
  const [startingSignIn, setStartingSignIn] = useState(false);
  const startingSignInRef = useRef(false);
  const [signInRequested, setSignInRequested] = useState(false);
  const [localSignInError, setLocalSignInError] = useState("");
  const [commandCopied, setCommandCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const [cloneOpen, setCloneOpen] = useState(false);
  const loginCommand = "gh auth login --hostname github.com";
  const loginError = signInError || localSignInError;
  const accountBusy = busy || startingSignIn;
  const showLoginHelp = !status?.authenticated && (signInRequested || loginPending || Boolean(loginError));
  useEffect(() => {
    if (!status?.authenticated) return;
    setSignInRequested(false);
    setLocalSignInError("");
    setCommandCopied(false);
    setCopyError("");
  }, [status?.authenticated]);
  const signIn = async () => {
    if (accountBusy || loginPending || startingSignInRef.current) return;
    startingSignInRef.current = true;
    setStartingSignIn(true);
    setSignInRequested(true);
    setLocalSignInError("");
    setCommandCopied(false);
    setCopyError("");
    try {
      await onSignIn();
    } catch (error) {
      setLocalSignInError(formatGitError(error));
    } finally {
      startingSignInRef.current = false;
      setStartingSignIn(false);
    }
  };
  const copyLoginCommand = async () => {
    setCommandCopied(false);
    setCopyError("");
    try {
      await navigator.clipboard.writeText(loginCommand);
      setCommandCopied(true);
    } catch {
      setCopyError("Couldn’t copy the command. Select it and copy it yourself.");
    }
  };
  const refresh = async () => {
    try { await onRefresh(); } catch (error) { setLocalSignInError(formatGitError(error)); }
  };
  const accountLabel = status?.authenticated ? status.name || status.login || "GitHub account"
    : status?.available ? status.error ? "GitHub needs attention" : "Not signed in" : "GitHub CLI not installed";
  const accountDetail = status?.authenticated ? `@${status.login}${status.email ? ` · ${status.email}` : ""}`
    : status?.error || (status?.available ? "Sign in through the GitHub CLI to clone and open pull requests." : "Install the official GitHub CLI to connect repositories.");
  const tone = status?.authenticated ? "ok" : status?.error ? "error" : status?.available ? "attention" : "unknown";
  return <>
    <SettingsGroup title="Account" note={<>Signs in through the official GitHub CLI. <SettingInfo label="How GitHub access works">Mythra Code never puts your GitHub token into prompts or project files. Agents with command access can still run credential-aware CLI tools, so use the same care you would in a terminal.</SettingInfo></>}>
      <SettingRow
        id="github.github-account"
        className="set-account-row"
        label={<span className="set-account-name"><span className="set-account-avatar" aria-hidden="true"><GitFork size={14} /></span>{accountLabel}</span>}
        description={accountDetail}
        status={<SettingStatus tone={accountBusy ? "busy" : tone}>{accountBusy ? "Checking…" : status?.authenticated ? "Connected" : status?.available ? status.error ? "Needs attention" : "Needs sign-in" : "Not set up"}</SettingStatus>}
        control={<>
          {!status?.authenticated && (status?.available
            ? <Button size="sm" variant="primary" icon={GitFork} busy={accountBusy} disabled={loginPending} onClick={() => void signIn()}>{loginPending ? "Waiting for sign-in" : loginError ? "Try again" : "Sign in"}</Button>
            : <Button size="sm" iconAfter={ExternalLink} onClick={() => void openUrl("https://cli.github.com/")}>Install GitHub CLI</Button>)}
          <IconButton size="sm" label="Refresh GitHub status" icon={RotateCcw} disabled={accountBusy} onClick={() => void refresh()} />
        </>}
      />
      {showLoginHelp && <div className="set-row stack" role="group" aria-label="Finish signing in">
        <div className="set-copy">
          <strong>{loginPending || (signInRequested && !loginError) ? "Finish signing in in your terminal" : "Sign in from a terminal"}</strong>
          <small>{loginPending || (signInRequested && !loginError) ? "If no terminal opened, run this command in Terminal or PowerShell, then refresh." : "Run this command in Terminal or PowerShell and follow GitHub’s prompts, then refresh."}</small>
          {loginError && <small className="set-error-text" role="alert">{loginError}</small>}
        </div>
        <div className="set-command">
          <code>{loginCommand}</code>
          <Button size="sm" icon={Copy} onClick={() => void copyLoginCommand()} aria-label="Copy GitHub sign-in command">{commandCopied ? "Copied" : "Copy"}</Button>
        </div>
        {copyError && <small className="set-error-text" role="alert">{copyError}</small>}
      </div>}
    </SettingsGroup>
    <SettingsGroup title="Repositories">
      <SettingRow id="github.clone-a-repository" label="Clone a repository…" description="Download a repository and add it as a project." onOpen={() => setCloneOpen(true)} />
    </SettingsGroup>
    <CloneRepositoryDialog open={cloneOpen} onClose={() => setCloneOpen(false)} signedIn={Boolean(status?.authenticated)} busy={busy} onClone={onClone} />
  </>;
}
