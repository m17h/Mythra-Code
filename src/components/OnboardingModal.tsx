import { EmptyState } from "./EmptyState";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  KeyRound,
  LoaderCircle,
  MessageSquare,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import "./OnboardingModal.css";
import type { CodexRuntimeStatus } from "../lib/codex";
import type { ClaudeRuntimeStatus } from "../lib/claude";
import type { CursorRuntimeStatus } from "../lib/cursor";
import { onboardingProviderReadiness, type OnboardingProviderStatus } from "../lib/onboardingReadiness";
import type { OnboardingSettingsDraft } from "../lib/onboardingSettings";
import type { Account, Provider, SettingsSection } from "../types";
import { useModalFocus } from "../hooks/useModalFocus";
import { ProviderLogo } from "./BrandLogos";
import { MythraMark } from "./MythraMark";

const CODEX_INSTALL_URL = "https://learn.chatgpt.com/docs/codex/cli";
const OPENROUTER_KEYS_URL = "https://openrouter.ai/settings/keys";
const OPENROUTER_GUIDE_URL = "https://openrouter.ai/docs/quickstart";
const CLAUDE_INSTALL_URL = "https://docs.anthropic.com/en/docs/claude-code/setup";
const CURSOR_INSTALL_URL = "https://cursor.com/docs/cli/installation";
const LM_STUDIO_SERVER_URL = "https://lmstudio.ai/docs/developer/core/server";

const STEPS = [
  { id: "connect", label: "Connect AI" },
  { id: "ready", label: "Choose a workspace" },
] as const;

/** Opens a Settings section while onboarding is suspended; `trigger` regains focus on resume.
    The provider selection only opens an account row and never changes the default. */
type OpenSettings = (section: SettingsSection, trigger: HTMLElement, draft?: OnboardingSettingsDraft) => void;
type Readiness = Record<Provider, OnboardingProviderStatus>;
type RuntimeInputs = { runtimeStatus: CodexRuntimeStatus | null; claudeStatus: ClaudeRuntimeStatus | null; cursorStatus: CursorRuntimeStatus | null };
type ProviderStage = "checking" | "install" | "update" | "connect" | "ready";
type HeadingRef = RefObject<HTMLHeadingElement | null>;

type ProviderInfo = { id: Provider; name: string; kind: string; runtime: string; guide: string };

const PROVIDERS: ProviderInfo[] = [
  { id: "openai", name: "OpenAI", kind: "ChatGPT plan or API key", runtime: "Codex CLI", guide: CODEX_INSTALL_URL },
  { id: "claude", name: "Claude", kind: "Claude plan or API key", runtime: "Claude Code", guide: CLAUDE_INSTALL_URL },
  { id: "cursor", name: "Cursor", kind: "Cursor plan", runtime: "Cursor Agent", guide: CURSOR_INSTALL_URL },
  { id: "openai_custom", name: "OpenAI Experimental", kind: "API key and base URL", runtime: "Codex CLI", guide: CODEX_INSTALL_URL },
  { id: "openrouter", name: "OpenRouter", kind: "API credits", runtime: "Codex CLI", guide: OPENROUTER_GUIDE_URL },
  { id: "lmstudio", name: "LM Studio", kind: "LM Studio server", runtime: "Codex CLI", guide: LM_STUDIO_SERVER_URL },
];

/** Mirrors the readiness helper's order of checks so the next step never contradicts the status. */
function providerStage(provider: Provider, inputs: RuntimeInputs, status: OnboardingProviderStatus): ProviderStage {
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

function providerNextStep(provider: ProviderInfo, stage: ProviderStage, status: OnboardingProviderStatus): string {
  if (stage === "ready" && status.verified === false) return "Saved credentials can be tried without opening sign-in. Refresh in Models & accounts to check the connection.";
  if (stage === "ready") return "Connected. You can choose a model below your message.";
  if (stage === "checking") return `Checking this computer for ${provider.runtime}…`;
  if (stage === "install") {
    return provider.runtime === "Codex CLI" && provider.id !== "openai"
      ? `${provider.name} runs through the Codex CLI. Install it first. Mythra Code detects it automatically.`
      : `Install ${provider.runtime}. Mythra Code detects it automatically.`;
  }
  if (stage === "update") return "Update the Codex CLI to a compatible version, then check again in Models & accounts.";
  if (provider.id === "openai_custom") return "Choose OpenAI Experimental in Models & accounts, then add an API key, a base URL and a model. Usage is billed to that key.";
  if (provider.id === "openrouter") return "Choose OpenRouter in Models & accounts, then add an API key. Paid models use your OpenRouter credits.";
  if (provider.id === "lmstudio") return "Start an LM Studio server with a model loaded. Choose LM Studio in Models & accounts and test the connection.";
  return provider.id === "openai"
    ? "Sign in to ChatGPT in your browser, or add an OpenAI API key for pay-as-you-go billing."
    : provider.id === "claude"
      ? "Under Anthropic, sign in to your Claude subscription or add an API key billed to your Claude Console account."
      : `Choose ${provider.name}, then follow the sign-in prompts in the terminal.`;
}

function defaultProvider(readiness: Readiness, inputs: RuntimeInputs, preferredProvider?: Provider): Provider | null {
  if (preferredProvider && readiness[preferredProvider].ready) return preferredProvider;
  const ready = PROVIDERS.find((provider) => readiness[provider.id].ready && readiness[provider.id].verified !== false);
  if (ready) return ready.id;
  if (preferredProvider) return preferredProvider;
  if (inputs.runtimeStatus?.available) return "openai";
  if (inputs.claudeStatus?.available) return "claude";
  if (inputs.cursorStatus?.available) return "cursor";
  return null;
}

/** Roving radio keys: arrows and Home/End move the selection and focus together. */
function roveRadio(event: ReactKeyboardEvent<HTMLElement>, index: number, count: number, select: (next: number) => void) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
  const targets: Partial<Record<string, number>> = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: count - 1 };
  const target = targets[event.key];
  if (target === undefined) return;
  event.preventDefault();
  const next = (target + count) % count;
  select(next);
  event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
}

/** `description` is read after the name via aria-describedby and never shown. */
type RadioOption<T extends string> = { id: T; label: string; description?: string; content: ReactNode; className?: string };

function RadioGroup<T extends string>({ label, value, options, onChange, className }: {
  label: string;
  value: T | null;
  options: RadioOption<T>[];
  onChange: (value: T) => void;
  className: string;
}) {
  const groupId = useId();
  const focusIndex = Math.max(0, options.findIndex((option) => option.id === value));
  return <div role="radiogroup" aria-label={label} className={className}>
    {options.map((option, index) => {
      const checked = option.id === value;
      const descriptionId = option.description ? `${groupId}-${option.id}-description` : undefined;
      return <button
        key={option.id}
        type="button"
        role="radio"
        aria-checked={checked}
        aria-label={option.label}
        aria-describedby={descriptionId}
        tabIndex={index === focusIndex ? 0 : -1}
        className={`${option.className ?? ""} ${checked ? "checked" : ""}`}
        onClick={() => onChange(option.id)}
        onKeyDown={(event) => roveRadio(event, index, options.length, (next) => onChange(options[next].id))}
      >{option.content}{descriptionId && <span id={descriptionId} className="sr-only">{option.description}</span>}</button>;
    })}
  </div>;
}

/** Collapsed by default; Escape inside an open disclosure closes it before it can skip the tour. */
function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const bodyId = useId();
  return <div
    className={`ob-disclosure ${expanded ? "expanded" : ""}`}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || !expanded || event.defaultPrevented) return;
      event.preventDefault();
      setExpanded(false);
      toggleRef.current?.focus();
    }}
  >
    <button ref={toggleRef} type="button" className="ob-disclosure-toggle" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}>
      <ChevronRight size={14} className="ob-chevron" aria-hidden="true" />
      <span>{summary}</span>
    </button>
    <div id={bodyId} className="ob-disclosure-body" hidden={!expanded}>{children}</div>
  </div>;
}

function PageHeading({ headingRef, id, title, children }: {
  headingRef: HeadingRef;
  id: string;
  title: string;
  children?: ReactNode;
}) {
  return <header className="ob-head">
    <h2 ref={headingRef} id={id} tabIndex={-1} data-autofocus>{title}</h2>
    {children && <p>{children}</p>}
  </header>;
}

function ConnectPage({ headingRef, readiness, inputs, onSettings, preferredProvider, onSetDefault }: {
  headingRef: HeadingRef;
  readiness: Readiness;
  inputs: RuntimeInputs;
  onSettings: OpenSettings;
  preferredProvider?: Provider;
  onSetDefault: (provider: Provider) => void;
}) {
  const headingId = useId();
  const [picked, setPicked] = useState<Provider | null>(null);
  const selectedId = picked ?? defaultProvider(readiness, inputs, preferredProvider);
  const selected = PROVIDERS.find((provider) => provider.id === selectedId) ?? null;
  const anyReady = PROVIDERS.some((provider) => readiness[provider.id].ready);

  let panel: ReactNode = <EmptyState variant="compact" className="ob-panel-empty" title="Choose a provider" text="Pick one to see how to connect it." />;
  if (selected) {
    const status = readiness[selected.id];
    const stage = providerStage(selected.id, inputs, status);
    const installGuide = selected.runtime === "Codex CLI" ? CODEX_INSTALL_URL : selected.guide;
    // Settings opens this account's row; the default provider is left alone.
    const openModels = (event: { currentTarget: HTMLElement }) => onSettings("models", event.currentTarget, { account: selected.id });
    panel = <div key={selected.id} className="ob-panel-body">
      <div className="ob-panel-head">
        <strong>{selected.name}</strong>
        <span className={`ob-status ${status.verified === false ? "unverified" : stage}`}><i aria-hidden="true" />{status.detail}</span>
      </div>
      <p>{providerNextStep(selected, stage, readiness[selected.id])}</p>
      <div className="ob-panel-actions">
        {stage === "install" || stage === "update"
          ? <button type="button" className="primary-button" onClick={() => void openUrl(installGuide)}>{stage === "update" ? "Update guide" : `Install ${selected.runtime}`} <ExternalLink size={13} /></button>
          : stage === "connect" && <button type="button" className="primary-button" onClick={openModels}>Models & accounts <ArrowRight size={13} /></button>}
        {stage === "ready" && status.verified !== false && selected.id !== preferredProvider && (
          <button type="button" className="primary-button" onClick={() => {
            onSetDefault(selected.id);
            headingRef.current?.focus();
          }}>Use {selected.name} as default</button>
        )}
        {stage !== "connect" && <button type="button" className="secondary-button" onClick={openModels}>Models & accounts</button>}
        {selected.id === "openrouter" && stage !== "ready" && <button type="button" className="ob-link" onClick={() => void openUrl(OPENROUTER_KEYS_URL)}>Create API key <ExternalLink size={12} /></button>}
        {stage !== "install" && stage !== "update" && <button type="button" className="ob-link" onClick={() => void openUrl(selected.guide)}>Setup guide <ExternalLink size={12} /></button>}
      </div>
      {stage === "ready" && preferredProvider && <small className="ob-panel-note" role="status">
        New threads use {PROVIDERS.find((entry) => entry.id === preferredProvider)?.name} unless a project has its own default.
      </small>}
    </div>;
  }

  return <section className="ob-page ob-connect" aria-labelledby={headingId}>
    <div className="ob-hero">
      <span className="ob-glyph" aria-hidden="true"><MythraMark /></span>
      <PageHeading headingRef={headingRef} id={headingId} title="Welcome to Mythra Code">
        Connect one AI provider to start. You can add more anytime.
      </PageHeading>
    </div>
    <RadioGroup
      label="AI provider"
      className="ob-providers"
      value={selectedId}
      onChange={setPicked}
      options={PROVIDERS.map(({ id, name, kind }) => ({
        id,
        label: name,
        description: `${kind}. ${readiness[id].detail}`,
        className: "ob-tile",
        content: <>
          <span className={`ob-tile-logo provider-logo ${id}`} aria-hidden="true"><ProviderLogo provider={id} size={18} /></span>
          <span className="ob-tile-name" aria-hidden="true">{name}</span>
          {/* Readiness in words under the name (a bare corner dot was
              unexplained); the full detail stays in the description. */}
          <span className={`ob-tile-state ${readiness[id].ready && readiness[id].verified !== false ? "on" : ""}`} aria-hidden="true">
            {readiness[id].ready ? readiness[id].verified === false ? "Check sign-in" : "Connected" : "Not set up"}
          </span>
        </>,
      }))}
    />
    <div className="ob-provider-panel ob-plinth">{panel}</div>
    {/* Stays mounted so only the selected provider's status is announced, not the whole panel. */}
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{selected ? `${selected.name}: ${readiness[selected.id].detail}` : ""}</p>
    {!anyReady && <p className="ob-caption centered">No provider is ready yet. You can keep exploring and connect one anytime.</p>}
  </section>;
}

/** Explanations only; the real picker lives under the composer. */
const PERMISSIONS = [
  { id: "read-only", Icon: Shield, name: "Read only", detail: "Start here to explore a project without granting file edits." },
  { id: "ask", Icon: ShieldCheck, name: "Ask to act", detail: "Allows project work and asks when more access is needed. Prompts vary by provider." },
  { id: "full", Icon: ShieldAlert, name: "Full access", detail: "Allows edits and commands across your computer without asking. Use only for trusted work." },
] as const;

function ReadyPage({ headingRef, readiness, projectPending, projectError, onSettings, onOpenProject, onStartChat }: {
  headingRef: HeadingRef;
  readiness: Readiness;
  projectPending: boolean;
  projectError: string;
  onSettings: OpenSettings;
  onOpenProject: () => void;
  onStartChat: () => void;
}) {
  const headingId = useId();
  const readyProviders = PROVIDERS.filter((provider) => readiness[provider.id].ready);
  const hasUnverified = readyProviders.some((provider) => readiness[provider.id].verified === false);
  const readyNames = readyProviders.map((provider) => readiness[provider.id].verified === false ? `${provider.name} (unverified)` : provider.name);
  const anyReady = readyNames.length > 0;
  return <section className="ob-page ob-ready" aria-labelledby={headingId}>
    <span className={`ob-ready-mark ${anyReady ? "" : "pending"}`} aria-hidden="true">{anyReady ? <Check size={24} strokeWidth={2.5} /> : <KeyRound size={22} />}</span>
    <PageHeading headingRef={headingRef} id={headingId} title="Where would you like to start?">
      Open a folder to work with code, or start a chat to plan an idea.
    </PageHeading>
    <div className="ob-status-line">
      {anyReady
        ? <span><i className={`ob-dot${hasUnverified ? "" : " on"}`} aria-hidden="true" />{hasUnverified ? "Accounts" : "Connected"}: {readyNames.join(", ")}</span>
        : <>
          <span><i className="ob-dot" aria-hidden="true" />No provider is connected yet.</span>
          <button type="button" className="primary-button" onClick={(event) => onSettings("models", event.currentTarget)}><KeyRound size={14} aria-hidden="true" />Set up in Models & accounts</button>
        </>}
    </div>
    {!anyReady && <p className="ob-caption centered">You can explore now and connect a provider before sending a message.</p>}
    <div className="ob-destinations">
      <button type="button" className="ob-destination" disabled={projectPending} aria-busy={projectPending || undefined} onClick={onOpenProject}>
        <span className="ob-dest-icon" aria-hidden="true">{projectPending ? <LoaderCircle size={17} className="ob-spin" /> : <FolderOpen size={17} />}</span>
        <span><strong>{projectPending ? "Choosing a folder…" : "Open a project"}</strong><small>Explore files and review edits</small></span>
        <ArrowRight size={14} className="ob-dest-arrow" aria-hidden="true" />
      </button>
      <button type="button" className="ob-destination" disabled={projectPending} onClick={onStartChat}>
        <span className="ob-dest-icon" aria-hidden="true"><MessageSquare size={17} /></span>
        <span><strong>Start a chat</strong><small>Ask a question without a folder</small></span>
        <ArrowRight size={14} className="ob-dest-arrow" aria-hidden="true" />
      </button>
    </div>
    {projectError && <p className="ob-error" role="alert">{projectError}</p>}
    <div className="ob-guide">
      <p><strong>New to a codebase?</strong> Choose <strong>Read only</strong> below the message box, then ask the agent to explain how the project works. You can change access later.</p>
      <Disclosure summary="What can the agent do?">
        <ul className="ob-perms">
          {PERMISSIONS.map(({ id, Icon, name, detail }) => <li key={id} className={`ob-perm ${id}`}>
            <span className="ob-perm-icon" aria-hidden="true"><Icon size={14} /></span>
            <span><strong>{name}</strong><small>{detail}</small></span>
          </li>)}
        </ul>
        <p className="ob-caption">Review enabled third-party tools separately. They may have their own permissions.</p>
      </Disclosure>
    </div>
  </section>;
}

export function OnboardingModal({
  open,
  preferredProvider,
  onSetDefault,
  runtimeStatus,
  claudeStatus = null,
  cursorStatus = null,
  account,
  openRouterReady,
  lmStudioReady = false,
  openAiCustomReady = false,
  onComplete,
  onOpenSettings,
  onAddProject,
  onStartChat,
}: {
  open: boolean;
  /** Browsing accounts never changes the saved default. */
  preferredProvider?: Provider;
  onSetDefault: (provider: Provider) => void;
  runtimeStatus: CodexRuntimeStatus | null;
  claudeStatus?: ClaudeRuntimeStatus | null;
  cursorStatus?: CursorRuntimeStatus | null;
  account: Account | null;
  openRouterReady: boolean;
  lmStudioReady?: boolean;
  openAiCustomReady?: boolean;
  onComplete: () => void;
  /** Suspends the tour (the caller sets `open` false) and reopens it on the same page afterwards.
      `draft` opens an account row without changing the default provider. */
  onOpenSettings: (section: SettingsSection, draft?: OnboardingSettingsDraft) => void;
  /** Resolves true once a project was added; false when the folder picker was cancelled. */
  onAddProject: () => Promise<boolean>;
  onStartChat: () => void;
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [projectPending, setProjectPending] = useState(false);
  const [projectError, setProjectError] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const projectPendingRef = useRef(false);
  const mountedRef = useRef(true);
  const completedRef = useRef(false);
  const complete = () => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete();
  };
  useModalFocus(dialogRef, open);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Step changes focus the new page heading. Resuming after Settings returns
  // focus to the control that opened it. The step itself is never reset here.
  useEffect(() => {
    if (!open) return;
    const trigger = returnFocusRef.current;
    returnFocusRef.current = null;
    if (trigger?.isConnected && dialogRef.current?.contains(trigger)) trigger.focus();
    else headingRef.current?.focus();
  }, [open, stepIndex]);

  // Only an Escape nothing else handled skips; arrow keys are left to the controls.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Node ? event.target : null;
      if (target && target !== document && target !== document.body && !dialogRef.current?.contains(target)) return;
      if (!completedRef.current) { completedRef.current = true; onComplete(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onComplete, open]);

  const readiness = useMemo(
    () => onboardingProviderReadiness({ runtimeStatus, claudeStatus, cursorStatus, account, openRouterReady, lmStudioReady, openAiCustomReady }),
    [account, claudeStatus, cursorStatus, lmStudioReady, openAiCustomReady, openRouterReady, runtimeStatus],
  );
  const inputs: RuntimeInputs = { runtimeStatus, claudeStatus, cursorStatus };

  const goTo = (index: number) => {
    const next = Math.min(STEPS.length - 1, Math.max(0, index));
    if (next === stepIndex) return;
    setDirection(next > stepIndex ? "forward" : "back");
    setStepIndex(next);
  };

  const openSettings: OpenSettings = (section, trigger, draft) => {
    returnFocusRef.current = trigger;
    if (draft) onOpenSettings(section, draft);
    else onOpenSettings(section);
  };

  const openProject = async () => {
    if (projectPendingRef.current) return;
    projectPendingRef.current = true;
    setProjectPending(true);
    setProjectError("");
    try {
      const added = await onAddProject();
      if (!mountedRef.current) return;
      if (added) complete();
    } catch (error) {
      if (!mountedRef.current) return;
      setProjectError(`Couldn’t open a project. ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      projectPendingRef.current = false;
      if (mountedRef.current) setProjectPending(false);
    }
  };

  const startChat = () => {
    complete();
    onStartChat();
  };

  const step = STEPS[stepIndex];
  let content: ReactNode;
  if (step.id === "connect") content = <ConnectPage headingRef={headingRef} readiness={readiness} inputs={inputs} onSettings={openSettings} preferredProvider={preferredProvider} onSetDefault={onSetDefault} />;
  else content = <ReadyPage headingRef={headingRef} readiness={readiness} projectPending={projectPending} projectError={projectError} onSettings={openSettings} onOpenProject={() => void openProject()} onStartChat={startChat} />;

  const last = stepIndex === STEPS.length - 1;
  return <div className={`modal-backdrop onboarding-backdrop ${open ? "open" : "closed"}`} aria-hidden={!open} inert={!open ? true : undefined}>
    <div ref={dialogRef} className="onboarding-modal" role="dialog" aria-modal="true" aria-label="Mythra Code onboarding">
      <div className="ob-header">
        <MythraMark className="ob-header-glyph" />
        <nav className="ob-stepper" aria-label="Onboarding progress">
          <ol>
            {STEPS.map((entry, index) => <li key={entry.id} className={`${index === stepIndex ? "current" : ""} ${index < stepIndex ? "done" : ""}`}>
              <button type="button" aria-label={entry.label} aria-current={index === stepIndex ? "step" : undefined} onClick={() => goTo(index)}>
                <span className="ob-step-num" aria-hidden="true">{index < stepIndex ? <Check size={11} strokeWidth={3} /> : index + 1}</span>
                <span className="ob-step-label" aria-hidden="true">{entry.label}</span>
              </button>
            </li>)}
          </ol>
        </nav>
        <button type="button" className="ob-close" onClick={complete} aria-label="Skip onboarding"><X size={16} /></button>
        <span className="ob-progress" aria-hidden="true"><i style={{ transform: `scaleX(${(stepIndex + 1) / STEPS.length})` }} /></span>
      </div>
      <div className={`ob-stage ${direction}`} key={step.id}>{content}</div>
      <footer className="ob-footer">
        <button type="button" className="ob-skip" onClick={complete}>{last ? "Close setup" : "Skip setup"}</button>
        <div className="ob-footer-nav">
          <span className="ob-count">{stepIndex + 1} of {STEPS.length}</span>
          {stepIndex > 0 && <button type="button" className="secondary-button" onClick={() => goTo(stepIndex - 1)}><ChevronLeft size={13} /> Back</button>}
          {!last && <button type="button" className="primary-button" onClick={() => goTo(stepIndex + 1)}>Continue <ChevronRight size={13} /></button>}
        </div>
      </footer>
    </div>
  </div>;
}
