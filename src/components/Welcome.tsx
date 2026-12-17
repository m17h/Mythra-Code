import "./Welcome.css";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, ArrowRight, ChevronRight, ExternalLink, FolderDown, FolderOpen, KeyRound, MessageSquare, RotateCcw } from "lucide-react";
import { Button, Input, Kbd, PixelStatus, ProviderMark, SegmentedControl } from "./ui";
import { MythraMark } from "./MythraMark";
import { AppSelectMenu, type AppSelectOption } from "./AppSelectMenu";
import { ClaudeBillingPanel, OpenAiApiKeyPanel, useProviderAuthOperation } from "./ProviderApiKeyPanel";
import { OpenAiCustomPanel, type OpenAiCustomConnection } from "./OpenAiCustomPanel";
import { openAiModelOptions, type RuntimeModel } from "./ModelPowerControl";
import { CLAUDE_FALLBACK_MODELS } from "./ClaudeModelControl";
import type { OpenRouterModel } from "./OpenRouterModelControl";
import { confirmDialog } from "../lib/confirmDialog";
import { cancelClaudeLogin, isClaudeDefaultModel, visibleClaudeModels, type ClaudeModel, type ClaudeRuntimeStatus } from "../lib/claude";
import { saveOpenRouterKey, type CodexRuntimeStatus } from "../lib/codex";
import type { CursorModel, CursorRuntimeStatus } from "../lib/cursor";
import type { LMStudioModel } from "../lib/lmStudio";
import { DEFAULT_CURSOR_MODEL, DEFAULT_LM_STUDIO_BASE_URL, DEFAULT_OPENAI_MODEL } from "../lib/appConfig";
import { latestSolModel } from "../lib/threadProvider";
import { openAiCustomModelDetail, OPENAI_CUSTOM_NO_MODELS } from "../lib/openaiCustom";
import { onboardingProviderReadiness, type OnboardingProviderStatus } from "../lib/onboardingReadiness";
import type { OnboardingSettingsDraft } from "../lib/onboardingSettings";
import { parseGitHubCloneTarget, type GitHubAccountStatus } from "../lib/github";
import { joinPath } from "../lib/paths";
import { friendlyError, formatGitError } from "../lib/errors";
import { isMacPlatform } from "../lib/platform";
import type { Account, AppSettings, PermissionMode, Provider, SettingsSection } from "../types";

/**
 * First run (05 P23): a full-window welcome, not a modal. Three steps (connect
 * an account, choose where to start, confirm what new threads use), shown as
 * three dots with no step names. Accounts connect in place; Settings opens
 * only as a fallback for something that can't be done here. The last step
 * lands on the real new-thread screen (the animated logo is untouched there).
 */

const CODEX_INSTALL_URL = "https://learn.chatgpt.com/docs/codex/cli";
const CLAUDE_INSTALL_URL = "https://docs.anthropic.com/en/docs/claude-code/setup";
const CURSOR_INSTALL_URL = "https://cursor.com/docs/cli/installation";
const OPENROUTER_KEYS_URL = "https://openrouter.ai/settings/keys";
const LM_STUDIO_SERVER_URL = "https://lmstudio.ai/docs/developer/core/server";

type Readiness = Record<Provider, OnboardingProviderStatus>;
type Stage = "checking" | "install" | "update" | "connect" | "ready";
type Tone = "ok" | "attention" | "unknown" | "working";
type SignInProvider = "openai" | "claude" | "cursor";
type Destination = { kind: "project"; name?: string } | { kind: "chat" } | null;

type ProviderInfo = { id: Provider; name: string; kind: string; runtime: string; install: string };

const PROVIDERS: ProviderInfo[] = [
  { id: "openai", name: "OpenAI", kind: "ChatGPT plan or API key", runtime: "Codex CLI", install: CODEX_INSTALL_URL },
  { id: "claude", name: "Claude", kind: "Claude plan or API key", runtime: "Claude Code", install: CLAUDE_INSTALL_URL },
  { id: "cursor", name: "Cursor", kind: "Cursor plan", runtime: "Cursor Agent", install: CURSOR_INSTALL_URL },
  { id: "openrouter", name: "OpenRouter", kind: "Pay-as-you-go API key", runtime: "Codex CLI", install: CODEX_INSTALL_URL },
  { id: "lmstudio", name: "LM Studio", kind: "Models on this computer", runtime: "Codex CLI", install: CODEX_INSTALL_URL },
  { id: "openai_custom", name: "Experiential Labs", kind: "Model gateway · API key", runtime: "Codex CLI", install: CODEX_INSTALL_URL },
];

const STEP_COUNT = 3;

type RuntimeInputs = { runtimeStatus: CodexRuntimeStatus | null; claudeStatus: ClaudeRuntimeStatus | null; cursorStatus: CursorRuntimeStatus | null };

/** Mirrors the readiness helper's order of checks, so the next step never contradicts the status. */
function providerStage(provider: Provider, inputs: RuntimeInputs, status: OnboardingProviderStatus): Stage {
  if (status.ready) return "ready";
  if (provider === "claude" || provider === "cursor") {
    const runtime = provider === "claude" ? inputs.claudeStatus : inputs.cursorStatus;
    if (!runtime) return "checking";
    return runtime.available ? "connect" : "install";
  }
  if (!inputs.runtimeStatus) return "checking";
  if (!inputs.runtimeStatus.available) return "install";
  if (!inputs.runtimeStatus.compatible) return "update";
  return "connect";
}

/** Status as a dot and a few words: never a pill, never colour alone. */
function tileStatus(info: ProviderInfo, stage: Stage, status: OnboardingProviderStatus, pending: boolean): { tone: Tone; text: string } {
  if (pending) return { tone: "working", text: info.id === "cursor" ? "Waiting for sign-in…" : "Waiting for your browser…" };
  if (stage === "ready") return status.verified === false ? { tone: "attention", text: "Can’t verify" } : { tone: "ok", text: "Connected" };
  if (stage === "checking") return { tone: "unknown", text: "Checking…" };
  if (stage === "install") return { tone: "unknown", text: `${info.runtime} not installed` };
  if (stage === "update") return { tone: "attention", text: "Codex CLI needs an update" };
  if (info.id === "openai" || info.id === "claude" || info.id === "cursor") return { tone: "unknown", text: `${info.runtime} found · sign in` };
  return { tone: "unknown", text: "Not set up" };
}

/** Ready first, then installed but signed out, then the rest; order otherwise as listed. */
function orderProviders(readiness: Readiness, inputs: RuntimeInputs): ProviderInfo[] {
  const rank = (info: ProviderInfo) => {
    const stage = providerStage(info.id, inputs, readiness[info.id]);
    if (stage === "ready") return readiness[info.id].verified === false ? 1 : 0;
    if (stage === "connect" && (info.id === "openai" || info.id === "claude" || info.id === "cursor")) return 2;
    return 3;
  };
  return PROVIDERS.map((info, index) => ({ info, index })).sort((a, b) => rank(a.info) - rank(b.info) || a.index - b.index).map(({ info }) => info);
}

type Catalogs = {
  runtimeModels: RuntimeModel[];
  claudeModels: ClaudeModel[];
  cursorModels: CursorModel[];
  openRouterModels: OpenRouterModel[];
  lmStudioModels: LMStudioModel[];
  openAiCustom?: OpenAiCustomConnection;
};

/** The same choices the default-model picker in Settings offers. */
function modelOptions(provider: Provider, selected: string, catalogs: Catalogs): AppSelectOption[] {
  let options: AppSelectOption[];
  if (provider === "openai") {
    options = openAiModelOptions(catalogs.runtimeModels).map((entry) => ({ value: entry.id, label: entry.name, detail: entry.tagline }));
  } else if (provider === "claude") {
    const source = catalogs.claudeModels.length ? catalogs.claudeModels : CLAUDE_FALLBACK_MODELS;
    options = visibleClaudeModels(source).map((entry) => ({ value: entry.id, label: entry.displayName, detail: entry.description || entry.resolvedModel, keywords: entry.resolvedModel, disabled: entry.disabled }));
  } else if (provider === "cursor") {
    options = (catalogs.cursorModels.length ? catalogs.cursorModels : [{ id: DEFAULT_CURSOR_MODEL, name: "Auto", configOptions: [] }])
      .map((entry) => ({ value: entry.id, label: entry.name || entry.id, detail: entry.id }));
  } else if (provider === "lmstudio") {
    options = catalogs.lmStudioModels.map((entry) => ({ value: entry.id, label: entry.displayName || entry.id, detail: `${entry.publisher}${entry.trainedForToolUse ? " · tool use" : ""}` }));
  } else if (provider === "openai_custom") {
    options = (catalogs.openAiCustom?.models ?? []).map((entry) => ({ value: entry.id, label: entry.id, detail: openAiCustomModelDetail(entry) }));
  } else {
    options = catalogs.openRouterModels.map((entry) => ({ value: entry.id, label: entry.name || entry.id, detail: entry.id, keywords: entry.description }));
  }
  const hiddenClaudeDefault = provider === "claude" && isClaudeDefaultModel(selected, catalogs.claudeModels.find((entry) => entry.id === selected)?.displayName);
  if (selected && !hiddenClaudeDefault && !options.some((entry) => entry.value === selected)) {
    options = [{ value: selected, label: selected, detail: "Current saved model" }, ...options];
  }
  return options.map((option) => ({ ...option, icon: <ProviderMark provider={provider} size={14} /> }));
}

function StatusLine({ tone, text, className = "" }: { tone: Tone; text: string; className?: string }) {
  return <span className={`welcome-status tone-${tone}${className ? ` ${className}` : ""}`}>
    {tone === "working" ? <PixelStatus state="working" size="xs" /> : <i aria-hidden="true" />}
    <span>{text}</span>
  </span>;
}

function StepHeading({ headingRef, id, title, children }: { headingRef: RefObject<HTMLHeadingElement | null>; id: string; title: string; children?: ReactNode }) {
  return <header className="welcome-head">
    <h1 ref={headingRef} id={id} tabIndex={-1}>{title}</h1>
    {children && <p>{children}</p>}
  </header>;
}

/* ------------------------------------------------------------------ *
 * Step 1: connect an account, in place
 * ------------------------------------------------------------------ */

type ConnectProps = {
  readiness: Readiness;
  inputs: RuntimeInputs;
  settings: AppSettings;
  account: Account | null;
  pending: Record<SignInProvider, boolean>;
  lmStudioModels: LMStudioModel[];
  lmStudioError: string;
  openAiCustom?: OpenAiCustomConnection;
  onSignIn: (provider: SignInProvider) => Promise<void> | void;
  onRecheck: (provider: Provider) => Promise<unknown> | void;
  onOpenAiBillingChanged: () => Promise<void>;
  onClaudeBillingChanged: () => Promise<unknown>;
  onOpenRouterKeySaved: (ready: boolean) => void;
  onTestLmStudio: (baseUrl: string) => Promise<LMStudioModel[]>;
  onSettingsChange: (edit: (current: AppSettings) => AppSettings) => void;
  onOpenSettings: (section: SettingsSection, draft?: OnboardingSettingsDraft) => void;
};

function ProviderPanel({ info, stage, status, waiting, visible, ...props }: ConnectProps & { info: ProviderInfo; stage: Stage; status: OnboardingProviderStatus; waiting: boolean; visible: boolean }) {
  const tone = tileStatus(info, stage, status, waiting);
  const [checking, setChecking] = useState(false);
  const recheck = async () => {
    if (checking) return;
    setChecking(true);
    try { await props.onRecheck(info.id); } catch { /* the status line says what is still missing */ } finally { setChecking(false); }
  };
  const checkAgain = <Button size="md" icon={RotateCcw} busy={checking} onClick={() => void recheck()}>{checking ? "Checking…" : "Check again"}</Button>;

  let body: ReactNode;
  if (stage === "checking") {
    body = <p className="welcome-panel-text"><PixelStatus state="working" size="sm" /> Looking for {info.runtime} on this computer…</p>;
  } else if (stage === "install") {
    body = <>
      <p className="welcome-panel-text">{info.runtime === "Codex CLI" && info.id !== "openai"
        ? `${info.name} runs through the Codex CLI. Install it, then come back. Mythra Code finds it automatically.`
        : `Install ${info.runtime}, then come back. Mythra Code finds it automatically.`}</p>
      <div className="welcome-panel-actions">
        <Button variant="primary" iconAfter={ExternalLink} onClick={() => void openUrl(info.install).catch(() => undefined)}>Install {info.runtime}</Button>
        {checkAgain}
      </div>
    </>;
  } else if (stage === "update") {
    body = <>
      <p className="welcome-panel-text">This version of the Codex CLI is too old for Mythra Code. Update it, then check again.</p>
      <div className="welcome-panel-actions">
        <Button variant="primary" iconAfter={ExternalLink} onClick={() => void openUrl(CODEX_INSTALL_URL).catch(() => undefined)}>Update guide</Button>
        {checkAgain}
      </div>
    </>;
  } else if (stage === "ready") {
    body = <>
      <p className="welcome-panel-text">{status.verified === false
        ? `${status.detail}. Check again, or continue and Mythra Code tries the saved sign-in when you send a message.`
        : `${status.detail}. You choose the model for new threads in the last step.`}</p>
      {status.verified === false && <div className="welcome-panel-actions">{checkAgain}</div>}
    </>;
  } else if (info.id === "openai" || info.id === "claude" || info.id === "cursor") {
    body = <SignInBody {...props} info={info} waiting={waiting} visible={visible} />;
  } else if (info.id === "openrouter") {
    body = <OpenRouterKeyBody onSaved={props.onOpenRouterKeySaved} />;
  } else if (info.id === "lmstudio") {
    body = <LmStudioBody settings={props.settings} models={props.lmStudioModels} error={props.lmStudioError} onTest={props.onTestLmStudio} onSettingsChange={props.onSettingsChange} />;
  } else if (props.openAiCustom) {
    body = <OpenAiCustomBody connection={props.openAiCustom} settings={props.settings} visible={visible} onSettingsChange={props.onSettingsChange} />;
  } else {
    // No in-app connection for this one yet: the account page in Settings.
    body = <div className="welcome-panel-actions">
      <Button variant="primary" iconAfter={ArrowRight} onClick={() => props.onOpenSettings("models", { account: info.id })}>Set up in Settings</Button>
    </div>;
  }

  return <section className="welcome-panel" aria-label={`${info.name} account`}>
    <header className="welcome-panel-head">
      <ProviderMark provider={info.id} size={20} />
      <span className="welcome-panel-title"><strong>{info.name}</strong><small>{info.kind}</small></span>
      <StatusLine {...tone} />
    </header>
    <div className="welcome-panel-body">{body}</div>
  </section>;
}

function SignInBody({ info, waiting, visible, inputs, account, onSignIn, onOpenAiBillingChanged, onClaudeBillingChanged }: ConnectProps & { info: ProviderInfo; waiting: boolean; visible: boolean }) {
  const provider = info.id as SignInProvider;
  const claudeApiBilling = provider === "claude" && inputs.claudeStatus?.billing === "apiKey";
  const [keyMode, setKeyMode] = useState(claudeApiBilling);
  const [starting, setStarting] = useState(false);
  const operation = useProviderAuthOperation();
  const noop = useCallback(() => {}, []);
  const signIn = async () => {
    if (starting) return;
    setStarting(true);
    try { await onSignIn(provider); } finally { setStarting(false); }
  };
  const signInLabel = provider === "openai" ? "Sign in with ChatGPT" : provider === "claude" ? "Sign in with Claude" : "Sign in with Cursor";

  if (keyMode && provider !== "cursor") {
    return <div className="welcome-key-panel">
      {provider === "openai"
        ? <OpenAiApiKeyPanel visible={visible} account={account} runtimeAvailable={Boolean(inputs.runtimeStatus?.available)} operation={operation} onChanged={onOpenAiBillingChanged} onBillingRead={noop} />
        : <ClaudeBillingPanel visible={visible} claudeStatus={inputs.claudeStatus} operation={operation} onChanged={onClaudeBillingChanged} />}
      <Button variant="link" size="sm" icon={ArrowLeft} onClick={() => setKeyMode(false)}>{provider === "openai" ? "Sign in with ChatGPT instead" : "Sign in with Claude instead"}</Button>
    </div>;
  }

  if (waiting) {
    return <>
      <p className="welcome-panel-text welcome-waiting" role="status">
        <PixelStatus state="working" size="sm" />
        {provider === "cursor" ? "Finish signing in in the Terminal window that opened. This page updates by itself." : "Finish signing in in your browser, then come back. This page updates by itself."}
      </p>
      <div className="welcome-panel-actions">
        {provider === "claude"
          ? <Button variant="link" size="sm" onClick={() => void cancelClaudeLogin().catch(() => undefined)}>Cancel</Button>
          : <Button variant="link" size="sm" onClick={() => void signIn()}>Start sign-in again</Button>}
      </div>
    </>;
  }

  return <>
    <p className="welcome-panel-text">{provider === "openai"
      ? `${info.runtime} is installed${inputs.runtimeStatus?.version ? ` (${inputs.runtimeStatus.version})` : ""}. Sign in with your ChatGPT plan, or bill an OpenAI API key instead.`
      : provider === "claude"
        ? `Claude Code is installed${inputs.claudeStatus?.version ? ` (${inputs.claudeStatus.version})` : ""}. Sign in with your Claude plan, or bill an Anthropic API key instead.`
        : `Cursor Agent is installed${inputs.cursorStatus?.version ? ` (${inputs.cursorStatus.version})` : ""}. Sign in with your Cursor plan.`}</p>
    <div className="welcome-panel-actions">
      <Button variant="primary" busy={starting} onClick={() => void signIn()}>{signInLabel}</Button>
      {provider !== "cursor" && <>
        <span className="welcome-or" aria-hidden="true">or</span>
        <Button icon={KeyRound} onClick={() => setKeyMode(true)}>Use an API key</Button>
      </>}
    </div>
    <p className="welcome-panel-note">{provider === "cursor" ? "Sign-in finishes in a Terminal window." : "We’ll open your browser. Come back here when you’re done."}</p>
  </>;
}

function OpenRouterKeyBody({ onSaved }: { onSaved: (ready: boolean) => void }) {
  const id = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    const value = key.trim();
    if (!value || busy) return;
    setBusy(true);
    setError("");
    try {
      await saveOpenRouterKey(value);
      setKey("");
      onSaved(true);
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      setBusy(false);
    }
  };
  return <form className="welcome-key-field" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <label htmlFor={`${id}-key`}>OpenRouter API key</label>
    <div className="welcome-key-input">
      <Input id={`${id}-key`} type="password" autoComplete="off" spellCheck={false} placeholder="sk-or-v1-…" value={key}
        invalid={Boolean(error)} aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}
        onChange={(event) => { setKey(event.target.value); setError(""); }} />
      <Button type="submit" size="sm" variant="primary" busy={busy} disabled={!key.trim()}>{busy ? "Saving…" : "Save key"}</Button>
    </div>
    {error && <p id={`${id}-error`} className="welcome-field-error" role="alert">{error}</p>}
    <p id={`${id}-help`} className="welcome-panel-note">Stored in your system keychain. Paid models use your OpenRouter credits. <button type="button" className="welcome-inline-link" onClick={() => void openUrl(OPENROUTER_KEYS_URL).catch(() => undefined)}>Get a key <ExternalLink size={12} aria-hidden="true" /></button></p>
  </form>;
}

function LmStudioBody({ settings, models, error, onTest, onSettingsChange }: { settings: AppSettings; models: LMStudioModel[]; error: string; onTest: (baseUrl: string) => Promise<LMStudioModel[]>; onSettingsChange: ConnectProps["onSettingsChange"] }) {
  const id = useId();
  const [url, setUrl] = useState(settings.lmStudioBaseUrl || DEFAULT_LM_STUDIO_BASE_URL);
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState(false);
  const [failure, setFailure] = useState("");
  const test = async () => {
    const baseUrl = url.trim() || DEFAULT_LM_STUDIO_BASE_URL;
    if (busy) return;
    setBusy(true);
    setTested(false);
    setFailure("");
    if (baseUrl !== settings.lmStudioBaseUrl) onSettingsChange((current) => ({ ...current, lmStudioBaseUrl: baseUrl }));
    try {
      await onTest(baseUrl);
    } catch (reason) {
      setFailure(friendlyError(reason));
    } finally {
      setBusy(false);
      setTested(true);
    }
  };
  // The app's own LM Studio state is the one source of truth (#134).
  const message: { text: string; error?: boolean } | null = !tested || busy ? null
    : failure ? { text: failure, error: true }
      : models.length && !error ? { text: `Connected · ${models.length} model${models.length === 1 ? "" : "s"} available` }
        : { text: error ? `Couldn’t reach LM Studio. ${error}` : "The server answered, but no model is loaded. Load one in LM Studio, then test again.", error: true };
  return <form className="welcome-key-field" onSubmit={(event) => { event.preventDefault(); void test(); }}>
    <p className="welcome-panel-text">Start the local server in LM Studio (Developer tab) with a model loaded, then test it here.</p>
    <label htmlFor={`${id}-url`}>Server address</label>
    <div className="welcome-key-input">
      <Input id={`${id}-url`} spellCheck={false} placeholder={DEFAULT_LM_STUDIO_BASE_URL} value={url} onChange={(event) => { setUrl(event.target.value); setTested(false); }} />
      <Button type="submit" size="sm" variant="primary" busy={busy}>{busy ? "Testing…" : "Test connection"}</Button>
    </div>
    {message
      ? <p className={message.error ? "welcome-field-error" : "welcome-panel-note"} role={message.error ? "alert" : "status"}>{message.text}</p>
      : <p className="welcome-panel-note">{models.length ? `${models.length} model${models.length === 1 ? "" : "s"} found on the saved server.` : "Keep the default address for a server on this computer."} <button type="button" className="welcome-inline-link" onClick={() => void openUrl(LM_STUDIO_SERVER_URL).catch(() => undefined)}>Server guide <ExternalLink size={12} aria-hidden="true" /></button></p>}
  </form>;
}

function OpenAiCustomBody({ connection, settings, visible, onSettingsChange }: { connection: OpenAiCustomConnection; settings: AppSettings; visible: boolean; onSettingsChange: ConnectProps["onSettingsChange"] }) {
  const [urlText, setUrlText] = useState<string | null>(null);
  return <div className="welcome-key-panel">
    <OpenAiCustomPanel visible={visible} connection={connection} settings={settings} urlText={urlText} onUrlText={setUrlText} onChange={onSettingsChange} />
  </div>;
}

function ConnectStep({ headingRef, headingId, order, selected, onSelect, onContinue, ...props }: ConnectProps & {
  headingRef: RefObject<HTMLHeadingElement | null>;
  headingId: string;
  order: ProviderInfo[];
  selected: Provider | null;
  onSelect: (provider: Provider) => void;
  onContinue: () => void;
}) {
  const { readiness, inputs, pending } = props;
  const pendingFor = (provider: Provider) => provider === "openai" || provider === "claude" || provider === "cursor" ? pending[provider] : false;
  const focusIndex = Math.max(0, order.findIndex((info) => info.id === selected));
  const selectedInfo = order.find((info) => info.id === selected) ?? null;
  const move = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); onSelect(order[index].id); onContinue(); return; }
    // The grid is two columns: ←/→ move along a row, ↑/↓ move between rows.
    const columns = event.currentTarget.parentElement ? getComputedStyle(event.currentTarget.parentElement).gridTemplateColumns.split(" ").length : 2;
    const deltas: Partial<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns };
    let next: number | undefined;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = order.length - 1;
    else if (deltas[event.key] !== undefined) next = (index + deltas[event.key]! + order.length) % order.length;
    if (next === undefined) return;
    event.preventDefault();
    onSelect(order[next].id);
    event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return <section className="welcome-step-body" aria-labelledby={headingId}>
    <div className="welcome-hero">
      <span className="welcome-mark" aria-hidden="true"><MythraMark /></span>
      <StepHeading headingRef={headingRef} id={headingId} title="Welcome to Mythra Code">Connect an AI account. You can add others later.</StepHeading>
    </div>
    <div className="welcome-tiles" role="radiogroup" aria-labelledby={headingId}>
      {order.map((info, index) => {
        const status = readiness[info.id];
        const stage = providerStage(info.id, inputs, status);
        const tone = tileStatus(info, stage, status, pendingFor(info.id));
        const checked = info.id === selected;
        return <button key={info.id} type="button" role="radio" aria-checked={checked} tabIndex={index === focusIndex ? 0 : -1}
          className={`welcome-tile${checked ? " is-selected" : ""}`} aria-label={`${info.name}, ${tone.text}`}
          onClick={() => onSelect(info.id)} onKeyDown={(event) => move(event, index)}>
          <ProviderMark provider={info.id} size={28} />
          <span className="welcome-tile-copy" aria-hidden="true">
            <strong>{info.name}</strong>
            <StatusLine {...tone} />
          </span>
        </button>;
      })}
    </div>
    {selectedInfo && <ProviderPanel key={selectedInfo.id} {...props} info={selectedInfo} visible
      stage={providerStage(selectedInfo.id, inputs, readiness[selectedInfo.id])} status={readiness[selectedInfo.id]} waiting={pendingFor(selectedInfo.id)} />}
    {/* Only the chosen provider's status is announced, not the whole grid. */}
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{selectedInfo ? `${selectedInfo.name}: ${readiness[selectedInfo.id].detail}` : ""}</p>
  </section>;
}

/* ------------------------------------------------------------------ *
 * Step 2: where to start
 * ------------------------------------------------------------------ */

function PlaceStep({ headingRef, headingId, githubStatus, githubBusy, onAddProject, onCloneProject, onRefreshGitHub, onStartChat, onOpenSettings, onChosen }: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  headingId: string;
  githubStatus: GitHubAccountStatus | null;
  githubBusy: boolean;
  onAddProject: () => Promise<boolean>;
  onCloneProject: (url: string, parent: string) => Promise<boolean>;
  onRefreshGitHub: () => Promise<void> | void;
  onStartChat: () => void;
  onOpenSettings: (section: SettingsSection, draft?: OnboardingSettingsDraft) => void;
  onChosen: (destination: Destination) => void;
}) {
  const id = useId();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneUrl, setCloneUrl] = useState("");
  const [cloneParent, setCloneParent] = useState("");
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState("");
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  // Read the GitHub CLI once on arrival, so the clone row says the truth.
  const refreshed = useRef(false);
  useEffect(() => {
    if (refreshed.current) return;
    refreshed.current = true;
    void Promise.resolve(onRefreshGitHub()).catch(() => undefined);
  }, [onRefreshGitHub]);

  const openFolder = async () => {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      if (await onAddProject() && mounted.current) onChosen({ kind: "project" });
    } catch (reason) {
      if (mounted.current) setError(`Couldn’t open that folder. ${friendlyError(reason)}`);
    } finally {
      if (mounted.current) setOpening(false);
    }
  };
  const target = parseGitHubCloneTarget(cloneUrl);
  const chooseParent = async () => {
    try {
      const selected = await openFolderDialog({ directory: true, multiple: false, title: "Choose where to put the repository", ...(cloneParent ? { defaultPath: cloneParent } : {}) });
      if (typeof selected === "string" && selected) { setCloneParent(selected); setCloneError(""); }
    } catch (reason) {
      setCloneError(friendlyError(reason));
    }
  };
  const clone = async () => {
    if (!target || !cloneParent || cloning) return;
    setCloning(true);
    setCloneError("");
    try {
      if (await onCloneProject(cloneUrl, cloneParent) && mounted.current) onChosen({ kind: "project", name: target.name });
    } catch (reason) {
      if (mounted.current) setCloneError(formatGitError(reason));
    } finally {
      if (mounted.current) setCloning(false);
    }
  };
  const githubReady = Boolean(githubStatus?.authenticated);

  return <section className="welcome-step-body" aria-labelledby={headingId}>
    <StepHeading headingRef={headingRef} id={headingId} title="Where do you want to start?">Work with code in a folder, or plan and ask in a chat. You can add more projects later.</StepHeading>
    <div className="welcome-places">
      <button type="button" className="welcome-place" disabled={opening} aria-busy={opening || undefined} onClick={() => void openFolder()}>
        <span className="welcome-place-icon" aria-hidden="true">{opening ? <PixelStatus state="working" size="sm" /> : <FolderOpen size={16} />}</span>
        <span className="welcome-place-copy"><strong>{opening ? "Choosing a folder…" : "Open a folder"}</strong><small>Work with code on this computer</small></span>
        <ChevronRight size={16} className="welcome-place-arrow" aria-hidden="true" />
      </button>
      {githubReady ? (
        <div className={`welcome-place-group${cloneOpen ? " is-open" : ""}`}>
          <button type="button" className="welcome-place" aria-expanded={cloneOpen} aria-controls={`${id}-clone`} onClick={() => setCloneOpen((open) => !open)}>
            <span className="welcome-place-icon" aria-hidden="true"><FolderDown size={16} /></span>
            <span className="welcome-place-copy"><strong>Clone from GitHub</strong><small>Download a repository into a new project{githubStatus?.login ? ` · @${githubStatus.login}` : ""}</small></span>
            <ChevronRight size={16} className="welcome-place-arrow" aria-hidden="true" />
          </button>
          {cloneOpen && <form id={`${id}-clone`} className="welcome-clone" onSubmit={(event) => { event.preventDefault(); void clone(); }}>
            <label htmlFor={`${id}-url`}>Repository URL</label>
            <Input id={`${id}-url`} autoFocus spellCheck={false} placeholder="https://github.com/owner/repository" value={cloneUrl} disabled={cloning}
              invalid={Boolean(cloneUrl.trim() && !target)} onChange={(event) => { setCloneUrl(event.target.value); setCloneError(""); }} />
            <div className="welcome-clone-parent">
              <Button size="sm" icon={FolderOpen} disabled={cloning} onClick={() => void chooseParent()}>{cloneParent ? "Change folder…" : "Choose folder…"}</Button>
              <span className="welcome-clone-path" title={cloneParent || undefined}>{target && cloneParent ? `Will create ${joinPath(cloneParent, target.name)}` : cloneParent || "Choose where the new folder goes"}</span>
            </div>
            {cloneUrl.trim() && !target && <p className="welcome-field-error" role="alert">Enter a GitHub repository URL, like https://github.com/owner/repository.</p>}
            {cloneError && <p className="welcome-field-error" role="alert">{cloneError}</p>}
            <div className="welcome-clone-actions">
              <Button type="submit" variant="primary" size="sm" busy={cloning} disabled={!target || !cloneParent}>{cloning ? "Cloning…" : "Clone"}</Button>
            </div>
          </form>}
        </div>
      ) : (
        <button type="button" className="welcome-place" onClick={() => onOpenSettings("github")}>
          <span className="welcome-place-icon" aria-hidden="true"><FolderDown size={16} /></span>
          <span className="welcome-place-copy"><strong>Clone from GitHub</strong><small>{githubBusy && !githubStatus ? "Checking GitHub…" : githubStatus?.available === false ? "Needs the GitHub CLI · set it up in Settings" : "Connect GitHub to clone · opens Settings"}</small></span>
          <ChevronRight size={16} className="welcome-place-arrow" aria-hidden="true" />
        </button>
      )}
      <button type="button" className="welcome-place" disabled={opening} onClick={() => { onStartChat(); onChosen({ kind: "chat" }); }}>
        <span className="welcome-place-icon" aria-hidden="true"><MessageSquare size={16} /></span>
        <span className="welcome-place-copy"><strong>Start a chat</strong><small>Plan or ask without a folder</small></span>
        <ChevronRight size={16} className="welcome-place-arrow" aria-hidden="true" />
      </button>
    </div>
    {error && <p className="welcome-field-error" role="alert">{error}</p>}
  </section>;
}

/* ------------------------------------------------------------------ *
 * Step 3: what new threads use
 * ------------------------------------------------------------------ */

const ACCESS_OPTIONS: Array<{ value: PermissionMode; label: string }> = [
  { value: "read-only", label: "Read only" },
  { value: "ask", label: "Ask to act" },
  { value: "full", label: "Full access" },
];
const ACCESS_NOTE: Record<PermissionMode, string> = {
  "read-only": "Agents can read and answer, but don’t change files. A good first look at a new codebase.",
  ask: "Agents work in the project and ask before anything outside it. Read only is a good first look at a new codebase.",
  full: "Agents edit and run commands anywhere without asking. Use only for trusted work.",
};

function ReadyStep({ headingRef, headingId, settings, readiness, catalogs, onSetDefault, onSettingsChange }: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  headingId: string;
  settings: AppSettings;
  readiness: Readiness;
  catalogs: Catalogs;
  onSetDefault: (provider: Provider) => void;
  onSettingsChange: (edit: (current: AppSettings) => AppSettings) => void;
}) {
  const providerOptions: AppSelectOption[] = PROVIDERS.map((info) => ({
    value: info.id,
    label: info.name,
    detail: readiness[info.id].ready ? "Connected" : "Not connected yet",
    icon: <ProviderMark provider={info.id} size={14} />,
  }));
  // The same implicit OpenAI default a fresh thread shows, without saving it.
  const shownModel = settings.provider === "openai" && !settings.defaultModelExplicit && (!settings.model || settings.model === DEFAULT_OPENAI_MODEL)
    ? latestSolModel(catalogs.runtimeModels) : settings.model;
  const models = modelOptions(settings.provider, shownModel, catalogs);
  const providerReady = readiness[settings.provider].ready;
  const permission = settings.permission ?? "ask";
  return <section className="welcome-step-body" aria-labelledby={headingId}>
    <StepHeading headingRef={headingRef} id={headingId} title="You’re set">Choose what new threads start with. Every thread can change it, and so can Settings.</StepHeading>
    <div className="welcome-ready">
      <div className="welcome-ready-row">
        <span className="welcome-ready-label" id={`${headingId}-model`}>New threads use</span>
        <div className="welcome-ready-control welcome-ready-pair">
          <AppSelectMenu portal value={settings.provider} options={providerOptions} ariaLabel="Default provider" onChange={(value) => onSetDefault(value as Provider)} />
          <AppSelectMenu key={settings.provider} portal value={shownModel} options={models} ariaLabel="Default model" placeholder="Choose a model"
            searchable={models.length > 8 || settings.provider === "openrouter"}
            emptyMessage={settings.provider === "lmstudio" ? "Connect LM Studio and load a model first." : settings.provider === "openai_custom" ? OPENAI_CUSTOM_NO_MODELS : "No models are available for this provider yet."}
            onChange={(model) => onSettingsChange((current) => ({ ...current, model, defaultModelExplicit: true }))} />
        </div>
        {!providerReady && <p className="welcome-ready-note tone-attention">This provider isn’t connected yet. Go back to connect it, or choose another.</p>}
      </div>
      <div className="welcome-ready-row">
        <span className="welcome-ready-label">Access</span>
        <div className="welcome-ready-control">
          <SegmentedControl label="Default access for new threads" value={permission} options={ACCESS_OPTIONS} onChange={(value) => onSettingsChange((current) => ({ ...current, permission: value }))} />
        </div>
        <p className="welcome-ready-note">{ACCESS_NOTE[permission]}</p>
      </div>
      <div className="welcome-ready-row welcome-tips">
        <span className="welcome-ready-label">Tips</span>
        <p className="welcome-ready-control welcome-tip-list">
          <span><Kbd shortcut="palette" variant="boxed" /> Search everything</span>
          <span><Kbd shortcut="settings" variant="boxed" /> Settings</span>
          <span><Kbd shortcut="shortcuts" variant="boxed" /> Shortcuts</span>
        </p>
      </div>
    </div>
  </section>;
}

/* ------------------------------------------------------------------ *
 * The surface
 * ------------------------------------------------------------------ */

export function Welcome({
  open,
  settings,
  runtimeStatus,
  claudeStatus = null,
  cursorStatus = null,
  account,
  accountChecks = {},
  openRouterReady,
  lmStudioReady = false,
  openAiCustom,
  signingIn,
  runtimeModels = [],
  claudeModels = [],
  cursorModels = [],
  openRouterModels = [],
  lmStudioModels = [],
  lmStudioError = "",
  githubStatus,
  githubBusy = false,
  projectName,
  onSignIn,
  onRecheck,
  onOpenAiBillingChanged,
  onClaudeBillingChanged,
  onOpenRouterKeySaved,
  onTestLmStudio,
  onSettingsChange,
  onSetDefault,
  onComplete,
  onOpenSettings,
  onAddProject,
  onCloneProject,
  onRefreshGitHub,
  onStartChat,
  onFinish,
}: {
  open: boolean;
  settings: AppSettings;
  runtimeStatus: CodexRuntimeStatus | null;
  claudeStatus?: ClaudeRuntimeStatus | null;
  cursorStatus?: CursorRuntimeStatus | null;
  account: Account | null;
  accountChecks?: Partial<Record<Provider, string>>;
  openRouterReady: boolean;
  lmStudioReady?: boolean;
  openAiCustom?: OpenAiCustomConnection;
  /** A browser or Terminal sign-in this app started and is waiting on. */
  signingIn: Record<SignInProvider, boolean>;
  runtimeModels?: RuntimeModel[];
  claudeModels?: ClaudeModel[];
  cursorModels?: CursorModel[];
  openRouterModels?: OpenRouterModel[];
  lmStudioModels?: LMStudioModel[];
  lmStudioError?: string;
  githubStatus: GitHubAccountStatus | null;
  githubBusy?: boolean;
  /** The project that is open now (after Open a folder or Clone). */
  projectName?: string;
  onSignIn: (provider: SignInProvider) => Promise<void> | void;
  /** "Check again": re-read that provider's runtime and account. */
  onRecheck: (provider: Provider) => Promise<unknown> | void;
  onOpenAiBillingChanged: () => Promise<void>;
  onClaudeBillingChanged: () => Promise<unknown>;
  onOpenRouterKeySaved: (ready: boolean) => void;
  onTestLmStudio: (baseUrl: string) => Promise<LMStudioModel[]>;
  onSettingsChange: (edit: (current: AppSettings) => AppSettings) => void;
  onSetDefault: (provider: Provider) => void;
  onComplete: () => void;
  /** Fallback only (GitHub sign-in, an account this page can't connect): suspends the welcome and resumes it afterwards. */
  onOpenSettings: (section: SettingsSection, draft?: OnboardingSettingsDraft) => void;
  /** Resolves true once a project was added; false when the folder picker was cancelled. */
  onAddProject: () => Promise<boolean>;
  onCloneProject: (url: string, parent: string) => Promise<boolean>;
  onRefreshGitHub: () => Promise<void> | void;
  onStartChat: () => void;
  /** After the last step: focus the new-thread composer. */
  onFinish?: () => void;
}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [destination, setDestination] = useState<Destination>(null);
  const completedRef = useRef(false);
  const skipAskingRef = useRef(false);

  const inputs: RuntimeInputs = { runtimeStatus, claudeStatus, cursorStatus };
  const readiness = useMemo(
    () => onboardingProviderReadiness({ runtimeStatus, claudeStatus, cursorStatus, account, openRouterReady, lmStudioReady, openAiCustomReady: openAiCustom?.ready }),
    [account, claudeStatus, cursorStatus, lmStudioReady, openAiCustom?.ready, openRouterReady, runtimeStatus],
  );
  const pending: Record<SignInProvider, boolean> = {
    openai: signingIn.openai || accountChecks.openai === "Waiting for sign-in…",
    claude: signingIn.claude || accountChecks.claude === "Waiting for sign-in…",
    cursor: signingIn.cursor || accountChecks.cursor === "Waiting for sign-in…",
  };

  // The tile order is decided once detection has answered, then held, so a
  // tile never jumps away from the pointer when its account connects.
  const orderRef = useRef<ProviderInfo[] | null>(null);
  const detected = Boolean(runtimeStatus && claudeStatus && cursorStatus);
  if (!orderRef.current && detected) orderRef.current = orderProviders(readiness, inputs);
  const order = orderRef.current ?? PROVIDERS;

  const [picked, setPicked] = useState<Provider | null>(null);
  const firstReady = order.find((info) => readiness[info.id].ready && readiness[info.id].verified !== false)?.id
    ?? order.find((info) => providerStage(info.id, inputs, readiness[info.id]) === "connect")?.id ?? order[0].id;
  const selected = picked ?? (detected ? firstReady : null);
  const anyReady = PROVIDERS.some((info) => readiness[info.id].ready);

  const complete = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete();
  }, [onComplete]);

  const skip = useCallback(async () => {
    if (completedRef.current || skipAskingRef.current) return;
    skipAskingRef.current = true;
    try {
      if (await confirmDialog("Skip setup?\n\nYou can open it again from Settings → General.", { confirmLabel: "Skip setup", cancelLabel: "Keep setting up" })) complete();
    } finally {
      skipAskingRef.current = false;
    }
  }, [complete]);

  const goTo = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(STEP_COUNT - 1, next));
    setStep((current) => {
      if (clamped === current) return current;
      setDirection(clamped > current ? "forward" : "back");
      return clamped;
    });
  }, []);

  const finish = () => {
    complete();
    onFinish?.();
  };

  // A new step announces itself: focus goes to its heading (no ring).
  const firstFocus = useRef(true);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
    if (!firstFocus.current) rootRef.current?.querySelector(".welcome-scroll")?.scrollTo({ top: 0 });
    firstFocus.current = false;
    return () => cancelAnimationFrame(frame);
  }, [open, step]);

  // Keys: Escape skips (asks first), ⌘[ / Ctrl+[ goes back, Enter on the page itself continues.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const root = rootRef.current;
      const target = event.target instanceof Element ? event.target : null;
      const inside = !target || target === document.body || Boolean(root?.contains(target));
      if (!inside) return;
      const mod = isMacPlatform() ? event.metaKey : event.ctrlKey;
      if (event.key === "Escape") {
        // A field or an open menu handles its own Escape first.
        if (target?.closest("input, textarea, [role='listbox'], [role='menu']")) return;
        event.preventDefault();
        void skip();
      } else if (mod && event.key === "[") {
        event.preventDefault();
        goTo(step - 1);
      } else if (event.key === "Enter" && !mod && !event.shiftKey && !event.altKey && (!target || target === document.body || target === headingRef.current || target === root)) {
        if (step === 0) { event.preventDefault(); goTo(1); }
        else if (step === 2) { event.preventDefault(); finish(); }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  const catalogs: Catalogs = { runtimeModels, claudeModels, cursorModels, openRouterModels, lmStudioModels, openAiCustom };
  const chosenProject = destination?.kind === "project" ? (destination.name ?? projectName) : undefined;
  const finishLabel = destination?.kind === "chat" ? "Start chatting" : destination?.kind === "project" ? `Open ${chosenProject ?? "project"}` : "Get started";

  let content: ReactNode;
  if (step === 0) {
    content = <ConnectStep headingRef={headingRef} headingId={headingId} order={order} selected={selected} onSelect={setPicked} onContinue={() => goTo(1)}
      readiness={readiness} inputs={inputs} settings={settings} account={account} pending={pending} lmStudioModels={lmStudioModels} lmStudioError={lmStudioError} openAiCustom={openAiCustom}
      onSignIn={onSignIn} onRecheck={onRecheck} onOpenAiBillingChanged={onOpenAiBillingChanged} onClaudeBillingChanged={onClaudeBillingChanged}
      onOpenRouterKeySaved={onOpenRouterKeySaved} onTestLmStudio={onTestLmStudio} onSettingsChange={onSettingsChange} onOpenSettings={onOpenSettings} />;
  } else if (step === 1) {
    content = <PlaceStep headingRef={headingRef} headingId={headingId} githubStatus={githubStatus} githubBusy={githubBusy}
      onAddProject={onAddProject} onCloneProject={onCloneProject} onRefreshGitHub={onRefreshGitHub} onStartChat={onStartChat} onOpenSettings={onOpenSettings}
      onChosen={(next) => { setDestination(next); goTo(2); }} />;
  } else {
    content = <ReadyStep headingRef={headingRef} headingId={headingId} settings={settings} readiness={readiness} catalogs={catalogs}
      onSetDefault={onSetDefault} onSettingsChange={onSettingsChange} />;
  }

  return <div ref={rootRef} className={`welcome-surface ${open ? "open" : "closed"}`} role="region" aria-label="Set up Mythra Code" aria-hidden={!open} inert={!open ? true : undefined}>
    <div className="welcome-titlebar" data-tauri-drag-region />
    <div className="welcome-scroll">
      <div className="welcome-column">
        <ol className="welcome-progress" aria-label={`Step ${step + 1} of ${STEP_COUNT}`}>
          {Array.from({ length: STEP_COUNT }, (_, index) => <li key={index} className={index === step ? "is-current" : index < step ? "is-done" : undefined} aria-hidden="true" />)}
        </ol>
        <div className={`welcome-step ${direction}`} key={step}>{content}</div>
      </div>
    </div>
    <footer className="welcome-footer">
      <div className="welcome-footer-inner">
        <div className="welcome-footer-start">
          {step > 0
            ? <Button variant="ghost" icon={ArrowLeft} shortcut={isMacPlatform() ? "⌘[" : "Ctrl+["} onClick={() => goTo(step - 1)}>Back</Button>
            : <Button variant="ghost" onClick={() => void skip()}>Skip for now</Button>}
        </div>
        <div className="welcome-footer-end">
          {step === 0 && (anyReady
            ? <Button variant="primary" size="lg" iconAfter={ArrowRight} onClick={() => goTo(1)}>Continue</Button>
            : <Button size="lg" iconAfter={ArrowRight} onClick={() => goTo(1)}>Continue without an account</Button>)}
          {step === 1 && <Button size="lg" onClick={() => { setDestination(null); goTo(2); }}>Decide later</Button>}
          {step === 2 && <Button variant="primary" size="lg" iconAfter={ArrowRight} onClick={finish}>{finishLabel}</Button>}
        </div>
      </div>
    </footer>
  </div>;
}
