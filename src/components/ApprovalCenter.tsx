import { AgentQuestionForm, type FormQuestion } from "./AgentQuestionForm";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowDown, ChevronDown, ExternalLink, MessageSquare, Pause, ShieldAlert, TriangleAlert, ChevronRight } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { JsonObject } from "../lib/codex";
import { approvalChoices, approvalFacts, riskSummary, type ApprovalChoice, type ApprovalPlan } from "../lib/approvalChoices";
import { isTopModalLayer, useModalFocus } from "../hooks/useModalFocus";
import { friendlyError } from "../lib/errors";
import { isMacPlatform } from "../lib/platform";
import { toast } from "./ui";
import type { PendingApproval } from "../types";
import { APP_TOOL_APPROVAL_METHOD } from "../lib/appTools/tools";
import { approvalPreviewImage } from "../lib/appTools/approval";

export const APPROVAL_GRACE_MS = 250;

/**
 * One decision per mounted approval. The first activation latches and disables
 * every action button so a double-click or repeated Enter cannot answer the
 * next queued request that swaps into the same DOM, and an activation grace
 * after mount keeps the buttons disabled long enough that an approval popping
 * up mid-typing cannot consume a stray Enter/Space already in flight.
 */
function useDecisionLock(grace = true): { locked: boolean; error: string; decide: (action: () => void | Promise<void>) => void } {
  const [submitted, setSubmitted] = useState(false);
  const [settling, setSettling] = useState(grace);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!grace) return;
    const timer = window.setTimeout(() => setSettling(false), APPROVAL_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [grace]);
  const locked = submitted || settling;
  return {
    locked,
    error,
    decide: (action: () => void | Promise<void>) => {
      if (locked) return;
      setSubmitted(true);
      setError("");
      const failed = (reason: unknown) => {
          setError(friendlyError(reason));
          setSubmitted(false);
      };
      try {
        const pending = action();
        if (pending) void pending.catch(failed);
      } catch (reason) {
        failed(reason);
      }
    },
  };
}

function ApprovalResponseError({ error }: { error: string }) {
  return error ? <div className="approval-response-error" role="alert">{error} You can try again.</div> : null;
}

function ApprovalFacts({ approval, id }: { approval: PendingApproval; id?: string }) {
  const facts = approvalFacts(approval);
  if (!facts.length) return null;
  return <dl className="approval-facts" id={id}>
    {facts.map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd className={fact.mono ? "mono" : undefined}>{fact.value}</dd></div>)}
  </dl>;
}

/** A compound or destructive command says so above the answers. */
function ApprovalRisk({ plan, id }: { plan: ApprovalPlan; id?: string }) {
  const text = riskSummary(plan.risk);
  return text ? <p className="approval-risk" id={id}><TriangleAlert size={14} aria-hidden="true" /><span>{text}</span></p> : null;
}

/** Exact scope of one wider grant: what it covers, how long, where it's saved. */
/**
 * One wider choice (Sol M05): the exact scope leads as a compact block (what
 * runs now, what later runs it allows, what it doesn't cover, how long it
 * lasts, where it is saved), then the explanation as a quieter note, then the
 * exact rule behind a disclosure. Nothing is removed; only the reading order
 * changes, so the facts come before the prose that restates them.
 */
function GrantScope({ choice, id }: { choice: ApprovalChoice; id: string }) {
  const hasScope = Boolean(choice.scope && choice.scope.length > 0);
  const exactLabel = choice.id === "execpolicy" ? "Exact rule the Codex CLI saves"
    : choice.id === "claude-suggestions" ? "Exact rule Claude saves" : "Exact access requested";
  return <div className="approval-grant-body" id={id}>
    {hasScope && <dl className="approval-scope">
      {choice.scope!.map((row, index) => <div key={`${row.label}-${index}`} className={row.excluded ? "excluded" : undefined}>
        <dt>{row.label}</dt><dd className={row.mono ? "mono" : undefined}>{row.value}</dd>
      </div>)}
    </dl>}
    {choice.detail && <p className={`approval-grant-detail${hasScope ? " secondary" : ""}`}>{choice.detail}</p>}
    {choice.exact && <details className="approval-exact">
      <summary className="lm-summary"><ChevronRight size={12} aria-hidden="true" className="lm-chevron" />{exactLabel}</summary>
      <pre>{choice.exact}</pre>
    </details>}
  </div>;
}

function ApprovalButtons({ plan, onChoose, disabled = false, riskId, approval }: { plan: ApprovalPlan; onChoose: (choice: ApprovalChoice) => void; disabled?: boolean; riskId?: string; approval: PendingApproval }) {
  const sharingPreview = approval.method === APP_TOOL_APPROVAL_METHOD && approval.params.sharingPreview === true;
  const preview = sharingPreview ? approvalPreviewImage(approval) : undefined;
  const [loaded, setLoaded] = useState<PendingApproval | null>(null);
  const [zoom, setZoom] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const moreId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const grantRefs = useRef(new Map<string, HTMLButtonElement>());
  const deny = plan.choices.find((choice) => choice.kind === "deny");
  const once = plan.choices.find((choice) => choice.kind === "once");
  const more = plan.choices.filter((choice) => choice.kind === "broader" || choice.kind === "denyBroader");
  // A risky command gets no filled "grant" button: Deny and Allow once weigh the same.
  const equal = Boolean(plan.risk);
  useEffect(() => { if (confirming) cancelRef.current?.focus(); }, [confirming]);
  const cancelConfirm = () => {
    const id = confirming;
    setConfirming(null);
    if (id) window.requestAnimationFrame(() => grantRefs.current.get(id)?.focus());
  };
  // ←/→ move between the answers (a toolbar), so a keyboard user who tabbed
  // in on Deny can reach Allow without passing other controls. "More
  // choices" leads on the left; Deny then Allow once sit on the right
  // (06 B.6 #90), so the answers keep one place in the card and the dialog.
  return <div className="approval-answer" onKeyDown={(event) => {
    if (event.key !== "Escape") return;
    // Escape steps back (confirmation, then More choices); it never answers.
    if (confirming) { event.preventDefault(); event.stopPropagation(); cancelConfirm(); }
    else if (moreOpen) { event.preventDefault(); event.stopPropagation(); setMoreOpen(false); toggleRef.current?.focus(); }
  }}>
    <ApprovalRisk plan={plan} id={riskId} />
    {sharingPreview && (preview ? <div style={{ maxHeight: "32vh", overflow: "auto", marginBottom: "8px" }}>
      <button type="button" style={{ padding: 0, border: 0, display: "block", background: "transparent", cursor: zoom ? "zoom-out" : "zoom-in", width: zoom ? "max-content" : "100%" }}
        aria-label={zoom ? "Fit screenshot to card" : "Inspect screenshot at full size"} onClick={() => setZoom(!zoom)}>
        <img alt="Exact project screenshot proposed for sharing" src={"data:image/png;base64," + preview}
          style={{ display: "block", width: zoom ? "auto" : "100%", maxWidth: "none" }}
          onLoad={() => setLoaded(approval)} onError={() => setLoaded(null)} />
      </button>
    </div> : <p role="alert">The snapshot is unavailable. Please decline this request.</p>)}
    <div className="approval-actions" role="toolbar" aria-label="Answer" onKeyDown={(event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (!buttons.length || index < 0) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : Math.min(buttons.length - 1, Math.max(0, index + (event.key === "ArrowRight" ? 1 : -1)));
      buttons[next].focus();
    }}>
      {more.length > 0 && <button ref={toggleRef} type="button" className="approval-more-toggle" disabled={disabled} aria-expanded={moreOpen} aria-controls={moreId}
        onClick={() => { setMoreOpen((value) => !value); setConfirming(null); }}>
        <span>{moreOpen ? "Fewer choices" : "More choices"}</span><ChevronDown size={12} aria-hidden="true" />
      </button>}
      {deny && <button type="button" className={`secondary-button approval-deny${deny.id === "decline" && deny.label !== "Deny" ? " neutral" : ""}`} disabled={disabled} onClick={() => onChoose(deny)}>{deny.label}</button>}
      {once && <button type="button" className={`${equal ? "secondary-button" : "primary-button"} approval-allow${equal ? " equal" : ""}`} disabled={disabled || (sharingPreview && (!preview || loaded !== approval))} onClick={() => onChoose(once)}>{once.label}</button>}
    </div>
    {more.length > 0 && <ul className="approval-more" id={moreId} aria-label="Wider choices" hidden={!moreOpen}>
      {more.map((choice) => {
        const bodyId = `${moreId}-${choice.id}`;
        const isConfirming = confirming === choice.id;
        return <li key={choice.id} className={`approval-grant${choice.kind === "denyBroader" ? " deny" : ""}${isConfirming ? " confirming" : ""}`}>
          <GrantScope choice={choice} id={bodyId} />
          {isConfirming ? <div className="approval-confirm" role="group" aria-label={`Confirm: ${choice.label}`} aria-describedby={`${bodyId}-confirm`}>
            <p id={`${bodyId}-confirm`}><TriangleAlert size={14} aria-hidden="true" /><span>{choice.confirm}</span></p>
            <div className="approval-confirm-actions">
              <button ref={cancelRef} type="button" className="secondary-button" onClick={cancelConfirm}>Cancel</button>
              <button type="button" className="secondary-button approval-grant-button confirm" disabled={disabled} onClick={() => onChoose(choice)}>{choice.confirmLabel ?? choice.label}</button>
            </div>
          </div> : <div className="approval-grant-actions">
            <button ref={(node) => { if (node) grantRefs.current.set(choice.id, node); else grantRefs.current.delete(choice.id); }} type="button"
              className={`secondary-button approval-grant-button${choice.kind === "denyBroader" ? " deny" : ""}`} disabled={disabled} aria-describedby={bodyId}
              onClick={() => { if (choice.confirm) setConfirming(choice.id); else onChoose(choice); }}>
              {choice.label}{choice.confirm ? "…" : ""}
            </button>
          </div>}
        </li>;
      })}
    </ul>}
    {plan.note && <p className="approval-note">{plan.note}</p>}
  </div>;
}

/** Window event that asks the visible approval card (or dialog) to take focus. */
export const FOCUS_APPROVAL_EVENT = "mythra:focus-approval";

export function approvalSummary(approval: PendingApproval): { title: string; reason: string; command: string } {
  if (approval.method === APP_TOOL_APPROVAL_METHOD) {
    return {
      title: String(approval.params.title ?? "Start this project command?"),
      reason: String(approval.params.reason ?? "A model in this conversation wants to start a saved project command."),
      command: String(approval.params.command ?? ""),
    };
  }
  if (approval.method === "openkiwi/subagents/change") {
    return {
      title: String(approval.params.title ?? "Update this project's sub-agents?"),
      reason: String(approval.params.reason ?? "The agent requested a project sub-agent setup change."),
      command: String(approval.params.command ?? ""),
    };
  }
  if (approval.method === "claude/can_use_tool") {
    const input = (approval.params.input ?? {}) as JsonObject;
    return {
      title: String(approval.params.title ?? approval.params.display_name ?? `Allow ${approval.params.tool_name ?? "this action"}?`),
      reason: String(approval.params.reason ?? approval.params.description ?? "Claude is requesting permission to continue."),
      command: String(input.command ?? input.file_path ?? approval.params.command ?? ""),
    };
  }
  const isFile = approval.method.includes("fileChange") || approval.method.includes("applyPatch");
  const permissions = approval.method === "item/permissions/requestApproval";
  const isCommand = approval.method === "item/commandExecution/requestApproval" || approval.method === "execCommandApproval";
  const isNetwork = approval.method === "item/commandExecution/requestApproval" && approval.params.networkApprovalContext != null;
  const commandValue = approval.params.command;
  return {
    title: isFile ? "Allow these file changes?" : permissions ? "Grant extra access?" : isNetwork ? "Allow this network connection?" : isCommand ? "Run this command?"
      : approval.method === "cursor/request_permission" ? "Allow this Cursor action?" : "Allow this action?",
    reason: String(approval.params.reason ?? "The agent is requesting permission to continue."),
    command: Array.isArray(commandValue) ? commandValue.join(" ") : String(commandValue ?? ""),
  };
}

/**
 * Set by the app around the conversation when the open thread's approval is
 * docked above the composer (03 P15). The conversation then keeps a one-line
 * marker where the request happened instead of a second card.
 */
export const ApprovalDocked = createContext(false);

/**
 * The open thread's approval, as the transcript shows it. Docked, it is a
 * marker that jumps to the card; otherwise (remote viewers, previews) it is
 * the card itself.
 */
export function InlineApprovalCard({ approval, onRespond }: { approval: PendingApproval; onRespond: (value: JsonObject) => void | Promise<void> }) {
  const docked = useContext(ApprovalDocked);
  if (docked) return <ApprovalMarker />;
  return <ApprovalCard approval={approval} onRespond={onRespond} />;
}

/** "Requested 12s ago": how long a request has waited, refreshed every few seconds. */
function requestedAgo(receivedAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - receivedAt) / 1000));
  if (seconds < 5) return "Requested just now";
  if (seconds < 60) return `Requested ${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Requested ${minutes}m ago`;
  return `Requested ${Math.floor(minutes / 60)}h ago`;
}

function RequestedAgo({ receivedAt }: { receivedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!Number.isFinite(receivedAt) || receivedAt <= 0) return null;
  return <span className="inline-approval-age ui-num" title={new Date(receivedAt).toLocaleTimeString()}>{requestedAgo(receivedAt, now)}</span>;
}

function ApprovalMarker() {
  return <div className="approval-marker">
    <Pause size={12} aria-hidden="true" />
    <span>Waiting for approval</span>
    <button type="button" className="approval-marker-jump" onClick={() => window.dispatchEvent(new CustomEvent(FOCUS_APPROVAL_EVENT))}>
      Jump to request<ArrowDown size={12} aria-hidden="true" />
    </button>
  </div>;
}

/**
 * The approval card docked at the top of the composer tray (03 P15), so it
 * sits next to the input and can't scroll away. No app-global modal: the
 * buttons never steal focus, and the card only takes focus when asked to
 * (FOCUS_APPROVAL_EVENT, ⇧⌘A), and then the card itself, never an answer,
 * so a stray Enter grants nothing. ⌘↩ allows once, but only while focus is
 * inside the card and only when the request is not flagged as risky.
 */
export function DockedApprovalCard({ approval, onRespond }: { approval: PendingApproval; onRespond: (value: JsonObject) => void | Promise<void> }) {
  return <ApprovalCard approval={approval} onRespond={onRespond} docked />;
}

function ApprovalCard({ approval, onRespond, docked = false }: { approval: PendingApproval; onRespond: (value: JsonObject) => void | Promise<void>; docked?: boolean }) {
  const { title, reason, command } = approvalSummary(approval);
  const plan = useMemo(() => approvalChoices(approval), [approval]);
  // Latch only — the card never steals focus, so no activation grace.
  const { locked, error, decide } = useDecisionLock(false);
  const describedId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const focusCard = () => {
      const card = cardRef.current;
      if (!card || document.querySelector("[data-approval-modal]")) return;
      card.scrollIntoView({ block: docked ? "nearest" : "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      card.focus({ preventScroll: true });
    };
    window.addEventListener(FOCUS_APPROVAL_EVENT, focusCard);
    return () => window.removeEventListener(FOCUS_APPROVAL_EVENT, focusCard);
  }, [docked]);
  const hasFacts = approvalFacts(approval).length > 0;
  const described = [`${describedId}-reason`, command && `${describedId}-command`, hasFacts && `${describedId}-facts`, plan.risk && `${describedId}-risk`].filter(Boolean).join(" ");
  const once = plan.choices.find((choice) => choice.kind === "once");
  const sharingPreview = approval.method === APP_TOOL_APPROVAL_METHOD && approval.params.sharingPreview === true;
  // Mythra's own cards (API-billed sub-agents, project changes) are answered
  // by a click only: ⌘↩ is the composer's send key.
  const quickAllow = docked && once && !plan.risk && !sharingPreview && !approval.method.startsWith("openkiwi/") ? once : undefined;
  return (
    <div
      ref={cardRef}
      className={`inline-approval${docked ? " docked" : ""}`}
      role="group"
      aria-label={title}
      aria-describedby={described}
      aria-keyshortcuts={quickAllow ? (isMacPlatform() ? "Meta+Enter" : "Control+Enter") : undefined}
      tabIndex={-1}
      data-inline-approval=""
      onKeyDown={(event) => {
        if (!quickAllow || event.key !== "Enter" || event.shiftKey || event.altKey || !(isMacPlatform() ? event.metaKey : event.ctrlKey)) return;
        if (!event.currentTarget.contains(document.activeElement)) return;
        event.preventDefault();
        decide(() => onRespond(quickAllow.response));
      }}
    >
      <span className="sr-only" role="status">Waiting for your approval</span>
      <div className="inline-approval-head">
        <span className="approval-shield" aria-hidden="true"><ShieldAlert size={docked ? 16 : 14} /></span>
        <strong>{title}</strong>
        {docked && <RequestedAgo receivedAt={approval.receivedAt} />}
        {quickAllow && <kbd className="inline-approval-key" aria-hidden="true">{isMacPlatform() ? "⌘↩" : "Ctrl+↩"} allows once</kbd>}
      </div>
      <p id={`${describedId}-reason`}>{reason}</p>
      {command && <pre className="approval-command" id={`${describedId}-command`}>{command}</pre>}
      <ApprovalFacts approval={approval} id={`${describedId}-facts`} />
      <ApprovalResponseError error={error} />
      <ApprovalButtons approval={approval} disabled={locked} plan={plan} riskId={`${describedId}-risk`} onChoose={(choice) => decide(() => onRespond(choice.response))} />
    </div>
  );
}

/**
 * A request from a thread that isn't open (03 P15, 05 P13). It no longer
 * takes over the screen; it stays impossible to miss instead:
 * - a pinned warning toast (no close button, never folded under "+N more")
 *   that stays until the request is answered, with Review (opens the
 *   dialog) and Open thread. If code or an action closes it while the
 *   request still waits, it comes back;
 * - "Needs approval" in the stage header's status;
 * - a line in the composer tray of whatever thread is open (below);
 * - the sidebar's and inbox's "needs you" marks, as before.
 * A request whose thread can't be opened here still opens the dialog at once.
 */
export function useApprovalElsewhereToast({ approval, label, others, suppressed, onReview, onOpen }: {
  approval: PendingApproval | null;
  label: string;
  others: number;
  suppressed: boolean;
  onReview: () => void;
  onOpen?: () => void;
}) {
  const toastId = useRef<string | null>(null);
  /** Bumped to show the toast again after something closed it early. */
  const [raise, setRaise] = useState(0);
  const actions = useRef({ onReview, onOpen });
  actions.current = { onReview, onOpen };
  const key = approval ? `${approval.threadId}:${approval.id}:${approval.receivedAt}` : "";
  const title = approval ? approvalSummary(approval).title : "";
  const openable = Boolean(onOpen);
  useEffect(() => {
    if (!key || suppressed) {
      const leaving = toastId.current;
      toastId.current = null;
      if (leaving) toast.dismiss(leaving);
      return;
    }
    let timer = 0;
    const id = toast.show({
      kind: "warning",
      title: `${label} needs approval`,
      detail: others > 0 ? `${title} · ${others} more waiting` : title,
      durationMs: 0,
      pinned: true,
      // Closed by one of its actions or by code while still current: raise it
      // again shortly. "Open thread" docks the request first when it works.
      onClose: () => {
        if (toastId.current !== id) return;
        toastId.current = null;
        timer = window.setTimeout(() => setRaise((value) => value + 1), 1_200);
      },
      actions: [
        { label: "Review", run: () => actions.current.onReview() },
        ...(openable ? [{ label: "Open thread", run: () => actions.current.onOpen?.() }] : []),
      ],
    });
    const previous = toastId.current;
    toastId.current = id;
    if (previous && previous !== id) toast.dismiss(previous);
    return () => window.clearTimeout(timer);
  }, [key, suppressed, label, title, others, openable, raise]);
  useEffect(() => () => {
    const leaving = toastId.current;
    toastId.current = null;
    if (leaving) toast.dismiss(leaving);
  }, []);
}

/** The composer tray's line for requests waiting in other threads. */
export function ApprovalElsewhereLine({ approval, label, others, onReview }: { approval: PendingApproval; label: string; others: number; onReview: () => void }) {
  const { title } = approvalSummary(approval);
  return <div className="composer-tray-row attention approval-elsewhere" role="status">
    <ShieldAlert size={14} aria-hidden="true" />
    <span><strong>{label}</strong> needs approval · {title}{others > 0 ? ` · ${others} more waiting` : ""}</span>
    <button type="button" onClick={onReview}>Review</button>
  </div>;
}

interface ApprovalContext {
  threadLabel?: string;
  pendingCount?: number;
  /** Close without answering (a request reviewed from another thread). */
  onLater?: () => void;
}

function StandardApproval({ approval, onRespond, threadLabel, pendingCount, onLater }: { approval: PendingApproval; onRespond: (value: JsonObject) => void | Promise<void> } & ApprovalContext) {
  const { title, reason, command } = approvalSummary(approval);
  const plan = useMemo(() => approvalChoices(approval), [approval]);
  const { locked, error, decide } = useDecisionLock();
  const id = useId();
  const hasFacts = approvalFacts(approval).length > 0;
  const describedBy = [command && `${id}-command`, hasFacts && `${id}-facts`, plan.risk && `${id}-risk`].filter(Boolean).join(" ");
  return <Modal title={title} description={reason} threadLabel={threadLabel} pendingCount={pendingCount} onLater={onLater} describedBy={describedBy}>{command && <pre className="approval-command" id={`${id}-command`}>{command}</pre>}<ApprovalFacts approval={approval} id={`${id}-facts`} /><ApprovalResponseError error={error} /><ApprovalButtons approval={approval} disabled={locked} plan={plan} riskId={`${id}-risk`} onChoose={(choice) => decide(() => onRespond(choice.response))} /></Modal>;
}

function UserInputRequest({ approval, onRespond, threadLabel, pendingCount, onLater }: { approval: PendingApproval; onRespond: (value: JsonObject) => void | Promise<void> } & ApprovalContext) {
  const claude = approval.method === "claude/can_use_tool";
  const input = (claude ? approval.params.input : approval.params) as JsonObject;
  const raw = (Array.isArray(input?.questions) ? input.questions : []) as Array<{ id?: string; question: string; isSecret?: boolean; multiSelect?: boolean; options?: FormQuestion["options"] }>;
  const questions = raw.map((question, index) => ({ id: question.id ?? String(index), title: question.question,
    options: question.options, multiSelect: question.multiSelect, secret: question.isSecret }));
  const { locked } = useDecisionLock();
  return <Modal title="The agent needs your input" description="Answer these questions to continue the task." threadLabel={threadLabel} pendingCount={pendingCount} onLater={onLater} questionDialog>
    <AgentQuestionForm focusOnMount draftKey={`approval:${JSON.stringify([approval.threadId, approval.id, approval.params.turnId, approval.params.itemId, approval.receivedAt])}`} questions={questions} disabled={locked} submitLabel="Continue"
      onCancel={() => onRespond(claude ? { behavior: "deny", message: "The user cancelled the questions." } : { answers: {} })}
      onSubmit={(answers) => onRespond(claude ? { behavior: "allow", updatedInput: { ...input,
        answers: Object.fromEntries(questions.map((question) => [question.title, answers[question.id].join(", ")])) } }
        : { answers: Object.fromEntries(questions.map((question) => [question.id, { answers: answers[question.id] }])) })} />
  </Modal>;
}

interface JsonSchemaProperty { type?: string; title?: string; description?: string; default?: unknown; enum?: unknown[] }

/**
 * Numeric fields keep the raw typed string in state — coercing per keystroke
 * turns "" into 0 and partial input like "1e" into NaN. Conversion happens
 * once on submit, and only when the input parses to a finite number.
 */
function submittedFieldValue(value: unknown, field: JsonSchemaProperty): unknown {
  if ((field.type === "number" || field.type === "integer") && typeof value === "string") {
    const numeric = Number(value);
    return value.trim() !== "" && Number.isFinite(numeric) ? numeric : value;
  }
  return value;
}

function McpRequest({ approval, onRespond, threadLabel, pendingCount, onLater }: { approval: PendingApproval; onRespond: (value: JsonObject) => void | Promise<void> } & ApprovalContext) {
  const mode = String(approval.params.mode ?? "form");
  const message = String(approval.params.message ?? "An MCP server is requesting information.");
  const url = typeof approval.params.url === "string" ? approval.params.url : null;
  const schema = (approval.params.requestedSchema ?? {}) as { properties?: Record<string, JsonSchemaProperty>; required?: string[] };
  const fields = useMemo(() => Object.entries(schema.properties ?? {}), [schema.properties]);
  const [content, setContent] = useState<Record<string, unknown>>(() => Object.fromEntries(fields.map(([key, value]) => [key, value.default ?? ""])));
  const { locked, error, decide } = useDecisionLock();
  const submittedContent = () => Object.fromEntries(fields.map(([key, field]) => [key, submittedFieldValue(content[key], field)]));
  return <Modal title={`${String(approval.params.serverName ?? "MCP")} needs your input`} description={message} threadLabel={threadLabel} pendingCount={pendingCount} onLater={onLater}>{url && <button className="elicitation-url" onClick={() => void openUrl(url)}><ExternalLink size={14} /> Open secure request</button>}{mode !== "url" && <div className="request-fields">{fields.map(([key, field]) => <label key={key}><span>{field.title || key}{schema.required?.includes(key) ? " *" : ""}</span>{field.description && <small>{field.description}</small>}{field.type === "boolean" ? <select value={String(content[key] ?? false)} onChange={(event) => setContent((current) => ({ ...current, [key]: event.target.value === "true" }))}><option value="false">No</option><option value="true">Yes</option></select> : field.enum ? <select value={String(content[key] ?? "")} onChange={(event) => setContent((current) => ({ ...current, [key]: event.target.value }))}>{field.enum.map((option) => <option key={String(option)} value={String(option)}>{String(option)}</option>)}</select> : <input type={field.type === "number" || field.type === "integer" ? "number" : "text"} value={String(content[key] ?? "")} onChange={(event) => setContent((current) => ({ ...current, [key]: event.target.value }))} />}</label>)}</div>}<ApprovalResponseError error={error} /><div className="approval-actions"><button className="secondary-button danger" disabled={locked} onClick={() => decide(() => onRespond({ action: "decline", content: null, _meta: null }))}>Decline</button><button className="primary-button" disabled={locked} onClick={() => decide(() => onRespond({ action: "accept", content: mode === "url" ? null : submittedContent(), _meta: null }))}>{mode === "url" ? "I’m done" : "Submit"}</button></div></Modal>;
}

/**
 * The approval dialog (05 P13): requests from threads that aren't open, or
 * questions that need a form. Top-anchored, no blur, 560px. Escape never
 * answers; when the request was opened for review from another thread it
 * closes the dialog ("Later") and the request keeps waiting in its toast and
 * the composer's tray line.
 */
function Modal({ title, description, threadLabel, pendingCount, onLater, questionDialog = false, describedBy = "", children }: { title: string; description: string; questionDialog?: boolean; describedBy?: string; children: ReactNode } & ApprovalContext) {
  const modalRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useModalFocus(modalRef, true, {
    // Keep the approval buttons out of initial focus so Enter cannot answer.
    initialFocus: () => modalRef.current?.querySelector<HTMLElement>("input, select, textarea") ?? headingRef.current,
  });
  useEffect(() => {
    const focusModal = () => { const modal = modalRef.current; if (modal && isTopModalLayer(modal) && !modal.contains(document.activeElement)) (headingRef.current ?? modal).focus(); };
    window.addEventListener(FOCUS_APPROVAL_EVENT, focusModal);
    return () => window.removeEventListener(FOCUS_APPROVAL_EVENT, focusModal);
  }, []);
  const total = pendingCount != null && pendingCount > 0 ? pendingCount + 1 : 0;
  return <div className="modal-backdrop approval-backdrop"><div ref={modalRef} className={`approval-modal${questionDialog ? " approval-question-modal" : ""}`} data-approval-modal="" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={[`${id}-description`, describedBy].filter(Boolean).join(" ")} tabIndex={-1} onKeyDown={(event) => {
    // The inner card can use Escape to step back. Unhandled Escape never answers.
    if (event.key !== "Escape" || !isTopModalLayer(event.currentTarget)) return;
    event.preventDefault();
    event.stopPropagation();
    onLater?.();
  }}>
    <div className="approval-heading">
      <div className="approval-shield"><ShieldAlert size={20} aria-hidden="true" /></div>
      <h2 ref={headingRef} id={`${id}-title`} tabIndex={-1}>{title}</h2>
      {(total > 0 || onLater) && <div className="approval-heading-end">
        {total > 0 && <span className="approval-position ui-num" title={`${total - 1} more request${total === 2 ? "" : "s"} waiting after this one`}>1 of {total}</span>}
        {onLater && <button type="button" className="approval-later" onClick={onLater} title="Close without answering. The request keeps waiting.">Later</button>}
      </div>}
    </div>
    <p id={`${id}-description`}>{description}</p>
    {threadLabel && <div className="approval-thread-line"><MessageSquare size={12} aria-hidden="true" /> Requested by <strong>{threadLabel}</strong></div>}
    {children}
  </div></div>;
}

export function ApprovalCenter({ approval, threadLabel, pendingCount, onLater, onRespond }: { approval: PendingApproval; onRespond: (value: JsonObject) => void | Promise<void> } & ApprovalContext) {
  const context = { threadLabel, pendingCount, onLater };
  if ((approval.method === "claude/can_use_tool" && approval.params.tool_name === "AskUserQuestion") || approval.method === "item/tool/requestUserInput" || approval.method === "cursor/ask_question") return <UserInputRequest approval={approval} onRespond={onRespond} {...context} />;
  if (approval.method === "mcpServer/elicitation/request") return <McpRequest approval={approval} onRespond={onRespond} {...context} />;
  return <StandardApproval approval={approval} onRespond={onRespond} {...context} />;
}
