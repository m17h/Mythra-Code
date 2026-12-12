import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Smartphone } from "lucide-react";
import { desktopSession } from "../hooks/desktopSession";
import { useModalFocus } from "../hooks/useModalFocus";
import type { JsonObject } from "../lib/codex";
import type { PendingApproval } from "../types";
import "./MobileCompanion.css";

interface Props {
  threadId: string;
  title: string;
  open: boolean;
  onClose: () => void;
  onHide: () => void;
  onShow: () => void;
  onDraft: (text: string) => boolean;
  onRespond: (approval: PendingApproval, result: JsonObject) => Promise<void>;
}

export function MobileCompanion(props: Props) {
  const mobile = desktopSession.mobile;
  const { session, busy, paired, suggestion, error } = useSyncExternalStore(mobile.subscribe, mobile.getSnapshot);
  const [approvals, setApprovals] = useState(false);
  const [questions, setQuestions] = useState(false);
  const [draftError, setDraftError] = useState("");
  const [showCode, setShowCode] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  // Removing the control surface revokes its explicit grant. Hiding the sheet
  // keeps the stop button available and never interrupts the engine.
  useLayoutEffect(() => () => mobile.dismiss(props.threadId), [mobile, props.threadId]);
  useLayoutEffect(() => {
    if (paired || !session) setShowCode(false);
    if (!session && !busy) {
      setApprovals(false);
      setQuestions(false);
    }
  }, [session, paired, busy]);
  useLayoutEffect(() => {
    if (!session && !busy && !props.open && !suggestion) props.onClose();
  }, [session, busy, props.open, props.onClose, suggestion]);
  const close = () => {
    if (session || suggestion) { setShowCode(false); props.onHide(); }
    else props.onClose();
  };
  useModalFocus(dialog, props.open, { onEscape: close });
  function stop() {
    mobile.stop(props.threadId);
    if (!suggestion) props.onClose();
  }
  if (!props.open) return <button type="button" className="mobile-session-active" onClick={props.onShow}>
    <Smartphone size={14}/>{suggestion ? "Review phone draft" : paired ? "Phone connected" : "Phone pairing"}
  </button>;
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="confirm-dialog mobile-session" role="dialog" aria-modal="true" aria-labelledby="mobile-session-title" ref={dialog}>
      <h2 id="mobile-session-title">Phone companion</h2>
      <strong>{props.title}</strong>
      {(draftError || error) && <p role="status">{draftError || error}</p>}
      {!session && !suggestion && <>
        <p>Show recent messages and live activity on one trusted phone for 20 minutes. This can include private text. The phone can suggest drafts for your review.</p>
        <p>Requires an SSH app on your phone with local port forwarding. Switching threads or computers ends sharing and clears pending suggestions.</p>
        <label><input type="checkbox" disabled={busy} checked={questions} onChange={(event) => setQuestions(event.target.checked)}/>
          Allow answers to single, non-secret Codex questions</label>
        <label><input type="checkbox" disabled={busy} checked={approvals} onChange={(event) => setApprovals(event.target.checked)}/>
          Allow one-time decisions on simple Codex command requests</label>
      </>}
      {session && !paired && <>
        <p>On your phone, use SSH to connect to this computer. Forward the phone’s loopback address to the same address here. Keep the tunnel open.</p>
        <code>{session.host} → {session.host}</code>
        <p>Open this address on your phone and enter the one-time code.</p>
        <code>http://{session.host}/</code>
        <button type="button" className="secondary-button" onClick={() => setShowCode(!showCode)}>{showCode ? "Hide code" : "Reveal pairing code"}</button>
        {showCode && <code className="mobile-session-secret">{session.pairing}</code>}
      </>}
      {session && paired && <p>Connected until {new Date(session.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. {approvals ? "One-time command decisions enabled." : "Approvals stay on this computer."} {questions && "Question answers enabled."}</p>}
      {suggestion && <>
        <strong>Suggested follow-up</strong>
        <pre>{suggestion}</pre>
        <div className="confirm-dialog-actions">
          <button className="secondary-button" onClick={() => { mobile.clearDraft(props.threadId, suggestion); setDraftError(""); }}>Discard</button>
          <button className="secondary-button" onClick={() => {
            if (!mobile.clearDraft(props.threadId, suggestion, props.onDraft)) { setDraftError("Use an empty, available composer to insert this draft."); return; }
            setDraftError(""); if (session) close(); else props.onClose();
          }}>Insert into composer</button>
        </div>
      </>}
      <div className="confirm-dialog-actions">
        {session && <button type="button" className="secondary-button danger" onClick={stop}>Stop sharing</button>}
        <button type="button" data-autofocus className="secondary-button" onClick={close}>{session ? "Hide" : "Close"}</button>
        {!session && !suggestion && <button type="button" className="primary-button" disabled={busy} onClick={() => void mobile.start({ threadId: props.threadId, title: props.title, approvals, questions, onRespond: props.onRespond })}>{busy ? "Starting…" : "Start session"}</button>}
      </div>
    </div>
  </div>;
}
